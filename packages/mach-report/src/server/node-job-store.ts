import { promises as fs } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { archiveJob, jobByteLength, jobChargedBytes, jobStoreBudget, pruneSettings, terminalJob, validateJobTombstone, type ReportJobStoreBudgetOptions, type ReportJobTombstone } from "./job-retention";
import { checkJobIdentity, cloneJob, ReportJobError, runnableJob, serializeJobJson, validateJobRecord, validateJobTransition, type ReportJobRecord, type ReportJobStore } from "./job-store";

export interface FileReportJobStore extends ReportJobStore { close(): Promise<void> }
export interface FileReportJobStoreOptions extends ReportJobStoreBudgetOptions { directory: string; recoverDeadOwner?: boolean }
function errorCode(error: unknown): string | undefined { return (error as NodeJS.ErrnoException)?.code; }
function fileName(scope: string, id: string): string { return createHash("sha256").update(JSON.stringify([scope, id])).digest("hex") + ".json"; }
async function readOptional(file: string): Promise<string | undefined> {
  try { return await fs.readFile(file, "utf8"); } catch (error) { if (errorCode(error) === "ENOENT") return; throw error; }
}
interface WriterLock { file: string; token: string }
const WRITER_LOCK = ".writer-lock";
const LOCK_TEMP = /^\.writer-lock\.pending-([1-9]\d*)-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function ownerState(pid: unknown): "live" | "dead" | "unknown" {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1) return "unknown";
  try { process.kill(pid, 0); return "live"; }
  catch (error) { return errorCode(error) === "ESRCH" ? "dead" : "unknown"; }
}

async function abandonedLock(file: string, recovery: boolean): Promise<boolean> {
  const text = await readOptional(file);
  if (text === undefined) return false;
  let owner: { pid?: unknown } | null;
  try { owner = JSON.parse(text) as { pid?: unknown } | null; }
  catch { throw new ReportJobError("conflict", "任务锁尚未完整写入或已损坏，拒绝自动移除"); }
  const state = ownerState(owner?.pid);
  if (state === "dead") return true;
  if (state === "unknown") throw new ReportJobError("conflict", "无法确认任务锁持有者已退出，拒绝自动移除");
  throw new ReportJobError("conflict", recovery ? "任务目录恢复正在进行，请稍后重试" : "任务目录的写入进程仍在运行");
}

async function writeLockFile(file: string, contents: string): Promise<void> {
  const handle = await fs.open(file, "wx", 0o600);
  try {
    try { await handle.writeFile(contents); await handle.sync(); }
    finally { await handle.close(); }
  } catch (error) { await fs.unlink(file).catch(() => undefined); throw error; }
}

async function publishLock(file: string): Promise<WriterLock> {
  const token = randomUUID(), contents = JSON.stringify({ pid: process.pid, token });
  const temporary = path.join(path.dirname(file), `${WRITER_LOCK}.pending-${process.pid}-${token}`);
  await writeLockFile(temporary, contents);
  try { await fs.link(temporary, file); }
  catch (error) {
    if (!["ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EPERM"].includes(errorCode(error) ?? "")) throw error;
    await writeLockFile(file, contents);
  } finally { await fs.unlink(temporary).catch(() => undefined); }
  return { file, token };
}

async function releaseLock(lock: WriterLock): Promise<void> {
  const value = await readOptional(lock.file);
  if (value && (JSON.parse(value) as { token?: string }).token === lock.token) await fs.unlink(lock.file);
}

function recoveryPath(writer: string, level: number): string {
  return level === 0 ? writer : level === 1 ? `${writer}.recovery` : `${writer}.recovery.${level}`;
}

async function acquireLock(writer: string, recover: boolean, level = 0): Promise<WriterLock> {
  const file = recoveryPath(writer, level);
  try { return await publishLock(file); }
  catch (error) { if (errorCode(error) !== "EEXIST") throw error; }
  if (!recover) throw new ReportJobError("conflict", "任务目录已有写入进程；多实例请使用数据库CAS适配器");
  await abandonedLock(file, level > 0);
  // Only the next recovery lock may remove this level's abandoned lock.
  const recovery = await acquireLock(writer, true, level + 1);
  let acquired: WriterLock;
  try {
    if (await abandonedLock(file, level > 0)) await fs.unlink(file);
    acquired = await publishLock(file);
  } catch (error) {
    await releaseLock(recovery).catch(() => undefined);
    if (errorCode(error) === "EEXIST") throw new ReportJobError("conflict", "任务目录已被其他进程打开");
    throw error;
  }
  try { await releaseLock(recovery); }
  catch (error) { await releaseLock(acquired).catch(() => undefined); throw error; }
  return acquired;
}
interface FileJobState {
  records: Map<string, { record: ReportJobRecord; bytes: number }>;
  tombstones: Map<string, { value: ReportJobTombstone; bytes: number }>;
  bytes: number; tombstoneBytes: number;
}
function acceptLoaded(state: FileJobState, file: string, value: ReportJobRecord | { tombstone: ReportJobTombstone }, budget: ReturnType<typeof jobStoreBudget>): void {
  if ("tombstone" in value) {
    const item = value.tombstone; validateJobTombstone(item); checkJobIdentity(item.scope, item.id);
    if (fileName(item.scope, item.id) !== file) throw new ReportJobError("input", "持久任务摘要身份不匹配");
    const bytes = jobByteLength(item); state.tombstoneBytes += bytes;
    state.tombstones.set(file, { value: item, bytes });
  } else {
    validateJobRecord(value, value.scope, value.id, value.revision - 1);
    if (fileName(value.scope, value.id) !== file) throw new ReportJobError("input", "持久任务文件身份不匹配");
    const bytes = jobChargedBytes(value, budget); state.bytes += bytes;
    state.records.set(file, { record: value, bytes });
  }
  if (state.bytes > budget.maxBytes || state.records.size > budget.maxRecords || state.tombstoneBytes > budget.maxTombstoneBytes || state.tombstones.size > budget.maxTombstones) throw new ReportJobError("capacity", "持久任务及控制状态预留超过目录预算");
}
async function loadRecords(directory: string, budget: ReturnType<typeof jobStoreBudget>): Promise<FileJobState> {
  const entries = await fs.readdir(directory);
  // Exclusive writer lock is already held: these are uncommitted remnants from a crashed writer.
  for (const file of entries.filter((name) => /^\.pending-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(name))) await fs.unlink(path.join(directory, file));
  for (const file of entries) {
    const pending = LOCK_TEMP.exec(file);
    if (pending && ownerState(Number(pending[1])) === "dead") {
      await fs.unlink(path.join(directory, file)).catch((error: unknown) => { if (errorCode(error) !== "ENOENT") throw error; });
    }
  }
  const files = entries.filter((file) => /^[a-f0-9]{64}\.json$/.test(file));
  if (files.length > budget.maxRecords + budget.maxTombstones) throw new ReportJobError("capacity", "持久任务数量超过目录预算");
  const state: FileJobState = { records: new Map(), tombstones: new Map(), bytes: 0, tombstoneBytes: 0 };
  for (const file of files) {
    const full = path.join(directory, file), stat = await fs.stat(full);
    if (stat.size > 4_000_000) throw new ReportJobError("capacity", "持久任务文件超过单文件预算");
    acceptLoaded(state, file, JSON.parse(await fs.readFile(full, "utf8")) as ReportJobRecord | { tombstone: ReportJobTombstone }, budget);
  }
  return state;
}
async function writeAtomic(directory: string, file: string, text: string): Promise<void> {
  const temporary = path.join(directory, `.pending-${randomUUID()}`);
  try {
    const handle = await fs.open(temporary, "wx", 0o600);
    try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
    await fs.rename(temporary, path.join(directory, file));
    const parent = await fs.open(directory, "r");
    try { await parent.sync(); } finally { await parent.close(); }
  } finally { await fs.unlink(temporary).catch((error: unknown) => { if (errorCode(error) !== "ENOENT") throw error; }); }
}

/** Durable local store with one process owner; database adapters provide multi-instance atomic CAS. */
export async function openFileReportJobStore(options: FileReportJobStoreOptions): Promise<FileReportJobStore> {
  const directory = path.resolve(options.directory), budget = jobStoreBudget(options);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const lock = await acquireLock(path.join(directory, WRITER_LOCK), options.recoverDeadOwner ?? false);
  let state: FileJobState;
  try { state = await loadRecords(directory, budget); }
  catch (error) { await releaseLock(lock); throw error; }
  let closed = false, pending = Promise.resolve();
  let closePromise: Promise<void> | undefined;
  const ensureOpen = () => { if (closed) throw new ReportJobError("closed", "持久任务存储已关闭"); };
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    ensureOpen();
    const task = pending.then(async () => {
      if ((JSON.parse(await fs.readFile(lock.file, "utf8")) as { token: string }).token !== lock.token) throw new ReportJobError("closed", "持久任务存储写入锁已失效");
      return operation();
    });
    pending = task.then(() => undefined, () => undefined); return task;
  };
  const write = async (file: string, text: string, commit: () => void) => {
    try { await writeAtomic(directory, file, text); }
    catch (error) {
      // Rename may have committed before directory fsync failed: reflect disk truth in the atomic ledger.
      if (await readOptional(path.join(directory, file)) === text) commit();
      throw error;
    }
    commit();
  };
  const persist: ReportJobStore["compareAndSwap"] = async (scope, id, revision, next) => {
    const snapshot = JSON.parse(serializeJobJson(next)) as ReportJobRecord;
    validateJobRecord(snapshot, scope, id, revision);
    return enqueue(async () => {
      const file = fileName(scope, id), previous = state.records.get(file);
      if ((previous?.record.revision ?? null) !== revision || state.tombstones.has(file)) return false;
      validateJobTransition(previous?.record, snapshot);
      const bytes = jobChargedBytes(snapshot, budget), total = state.bytes - (previous?.bytes ?? 0) + bytes;
      if (total > budget.maxBytes || !previous && state.records.size >= budget.maxRecords) throw new ReportJobError("capacity", "持久任务容量已满，请清理终态任务或扩大显式预算");
      await write(file, serializeJobJson(snapshot), () => { state.records.set(file, { record: snapshot, bytes }); state.bytes = total; });
      return true;
    });
  };
  const prune: NonNullable<ReportJobStore["prune"]> = async (options) => {
    const settings = pruneSettings(options);
    return enqueue(async () => {
      const result = { archived: 0, expired: 0 };
      for (const [file, item] of state.tombstones) {
        if (result.expired >= settings.limit) break;
        if (item.value.expiresAt > settings.now) continue;
        await fs.unlink(path.join(directory, file));
        state.tombstones.delete(file); state.tombstoneBytes -= item.bytes; result.expired++;
      }
      for (const [file, item] of state.records) {
        if (result.archived + result.expired >= settings.limit || state.tombstones.size >= budget.maxTombstones || state.tombstoneBytes >= budget.maxTombstoneBytes) break;
        if (!terminalJob(item.record) || item.record.updatedAt > settings.terminalBefore) continue;
        const candidate = archiveJob(item.record, settings.now + settings.tombstoneRetentionMs, budget.maxTombstoneBytes - state.tombstoneBytes);
        if (!candidate) continue;
        const { value, bytes } = await candidate;
        await write(file, serializeJobJson({ tombstone: value }), () => {
          state.tombstones.set(file, { value, bytes }); state.tombstoneBytes += bytes;
          state.records.delete(file); state.bytes -= item.bytes;
        });
        result.archived++;
      }
      if (result.expired) {
        const parent = await fs.open(directory, "r");
        try { await parent.sync(); } finally { await parent.close(); }
      }
      return result;
    });
  };
  return {
    read: async (scope, id) => { ensureOpen(); checkJobIdentity(scope, id); await pending; const value = state.records.get(fileName(scope, id)); return value ? cloneJob(value.record) : undefined; },
    readTombstone: async (scope, id) => { ensureOpen(); checkJobIdentity(scope, id); await pending; const value = state.tombstones.get(fileName(scope, id)); return value ? cloneJob(value.value) : undefined; },
    candidates: async (now, limit) => { ensureOpen(); await pending; return Array.from(state.records.values(), (value) => value.record).filter((record) => runnableJob(record, now)).sort((a, b) => a.createdAt - b.createdAt).slice(0, limit).map(cloneJob); },
    compareAndSwap: persist, prune,
    close: () => {
      if (!closePromise) {
        closed = true;
        closePromise = (async () => {
          await pending;
          await releaseLock(lock);
        })();
      }
      return closePromise;
    }
  };
}
