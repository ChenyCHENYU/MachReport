// @vitest-environment node
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryReportDocumentStore, readReportDocumentPages, writeReportDocument, type ReportDocumentStore } from "../server";
import { openFileReportDocumentStore } from "../server/node-document-store";
import { RENDER_PLAN_SCHEMA_VERSION, type PlanPage } from "../schema/render-plan";

const page = (value = "hello"): PlanPage => ({ pageWidthMm: 210, pageHeightMm: 297, components: [{ kind: "text", leftMm: 5, topMm: 5, widthMm: 20, heightMm: 10, text: value }] });
const identity = { scope: "tenant-a", id: "report", version: "query-1", plan: { schemaVersion: RENDER_PLAN_SCHEMA_VERSION } };
const cancelled = { code: "cancelled", message: "报表文档生成已取消" } as const;
const generationFailed = { code: "generation", message: "报表文档生成失败" } as const;
const folderFor = (directory: string, id: string) => path.join(directory, createHash("sha256").update(JSON.stringify([identity.scope, id])).digest("hex"));
const folders: string[] = [];
afterEach(async () => { for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true }); });
async function temporary(): Promise<string> { const folder = await mkdtemp(path.join(tmpdir(), "mach-document-")); folders.push(folder); return folder; }
async function onePageFailureCapacity(): Promise<number> {
  const store = createMemoryReportDocumentStore();
  await store.create(identity);
  await store.append(identity.scope, identity.id, identity.version, 0, page("kept"));
  return (await store.fail(identity.scope, identity.id, identity.version, 1, cancelled)).bytes;
}
async function checkStore(store: ReportDocumentStore): Promise<void> {
  const manifest = await store.create(identity);
  const input = page("original"), writing = store.append(identity.scope, identity.id, identity.version, manifest.revision, input);
  input.components[0]!.text = "mutated";
  const next = await writing;
  expect(next).toMatchObject({ pageCount: 1, state: "building", revision: 1 });
  expect((await store.readPage(identity.scope, identity.id, identity.version, 0))?.components[0]?.text).toBe("original");
  await expect(store.append(identity.scope, identity.id, identity.version, 0, page())).rejects.toMatchObject({ code: "conflict" });
  await expect(store.readPage(identity.scope, identity.id, "different", 0)).rejects.toMatchObject({ code: "conflict" });
  expect(await store.read("tenant-b", identity.id)).toBeUndefined();
  await expect(store.readPage("tenant-b", identity.id, identity.version, 0)).rejects.toMatchObject({ code: "missing" });
  const window = await readReportDocumentPages(store, { ...identity, limit: 1 });
  expect(window.nextPage).toBe(1); expect(window.pages).toHaveLength(1); expect(window.manifest.state).toBe("building");
  const second = await store.append(identity.scope, identity.id, identity.version, 1, page("second"));
  await store.complete(identity.scope, identity.id, identity.version, second.revision);
  const tail = await readReportDocumentPages(store, { ...identity, fromPage: window.nextPage });
  expect(tail.pages[0]?.components[0]?.text).toBe("second"); expect(tail.manifest.state).toBe("complete");
  await expect(store.append(identity.scope, identity.id, identity.version, 3, page())).rejects.toMatchObject({ code: "conflict" });
  tail.pages[0]!.components[0]!.text = "output mutation";
  expect((await store.readPage(identity.scope, identity.id, identity.version, 1))?.components[0]?.text).toBe("second");
}
describe("bounded progressive report documents", () => {
  it("isolates scope/version, append CAS and input/output snapshots in memory", async () => { await checkStore(createMemoryReportDocumentStore()); });
  it("retains pages on disk across reopen and locks against a second writer", async () => {
    const directory = await temporary(), store = await openFileReportDocumentStore({ directory });
    try {
      await checkStore(store);
      await expect(openFileReportDocumentStore({ directory })).rejects.toMatchObject({ code: "conflict" });
    } finally { await store.close(); }
    await expect(store.read(identity.scope, identity.id)).rejects.toMatchObject({ code: "closed" });
    const reopened = await openFileReportDocumentStore({ directory });
    try {
      expect((await reopened.read(identity.scope, identity.id))?.pageCount).toBe(2);
      expect((await reopened.readPage(identity.scope, identity.id, identity.version, 1))?.components[0]?.text).toBe("second");
      await expect(reopened.remove(identity.scope, identity.id, "wrong-version")).rejects.toMatchObject({ code: "conflict" });
      expect(await reopened.remove(identity.scope, identity.id, identity.version)).toBe(true);
      expect(await reopened.remove(identity.scope, identity.id, identity.version)).toBe(false);
    } finally { await reopened.close(); }
  });
  it("recovers a first write interrupted before the manifest rename even at the document limit", async () => {
    const directory = await temporary(), store = await openFileReportDocumentStore({ directory, maxDocuments: 1 });
    try { await writeReportDocument(store, { ...identity, pages: [page("kept")] }); }
    finally { await store.close(); }

    const empty = folderFor(directory, "interrupted-before-write");
    const pending = folderFor(directory, "interrupted-before-rename");
    await mkdir(empty);
    await mkdir(pending);
    await writeFile(path.join(pending, "manifest.json.pending-00000000-0000-4000-8000-000000000000"), "{");

    const reopened = await openFileReportDocumentStore({ directory, maxDocuments: 1 });
    try {
      expect(await reopened.read(identity.scope, identity.id)).toMatchObject({ state: "complete", pageCount: 1 });
      expect(await reopened.readPage(identity.scope, identity.id, identity.version, 0)).toEqual(page("kept"));
      expect(await reopened.read(identity.scope, "interrupted-before-rename")).toBeUndefined();
      expect((await readdir(directory)).sort()).toEqual([".document-writer-lock", path.basename(folderFor(directory, identity.id))].sort());
    } finally { await reopened.close(); }
  });
  it("refuses to delete a document with a missing manifest and unexpected remaining content", async () => {
    const directory = await temporary(), folder = folderFor(directory, identity.id);
    await mkdir(folder);
    const file = path.join(folder, "0.json");
    const contents = JSON.stringify(page("may have been committed"));
    await writeFile(file, contents);
    await expect(openFileReportDocumentStore({ directory })).rejects.toMatchObject({ code: "input" });
    expect(await readFile(file, "utf8")).toBe(contents);
    expect(await readdir(directory)).not.toContain(".document-writer-lock");
  });
  it("bounds counts, page bytes, total bytes and read windows without partial commits", async () => {
    expect(() => createMemoryReportDocumentStore({ maxPages: 0 })).toThrow(/预算/);
    const store = createMemoryReportDocumentStore({ maxDocuments: 1, maxPages: 1 });
    await store.create(identity);
    await expect(store.create({ ...identity, id: "other" })).rejects.toMatchObject({ code: "capacity" });
    await expect(store.create(identity)).rejects.toMatchObject({ code: "conflict" });
    await store.append(identity.scope, identity.id, identity.version, 0, page());
    await expect(store.append(identity.scope, identity.id, identity.version, 1, page())).rejects.toMatchObject({ code: "capacity" });
    expect((await store.read(identity.scope, identity.id))?.pageCount).toBe(1);
    await expect(readReportDocumentPages(store, { ...identity, maxBytes: 1 })).rejects.toMatchObject({ code: "capacity" });
    await expect(readReportDocumentPages(store, { ...identity, limit: 33 })).rejects.toMatchObject({ code: "input" });
    const small = createMemoryReportDocumentStore({ maxBytes: 350 }); await small.create(identity);
    await expect(small.append(identity.scope, identity.id, identity.version, 0, page("x".repeat(300)))).rejects.toMatchObject({ code: "capacity" });
    expect((await small.read(identity.scope, identity.id))?.pageCount).toBe(0);
    expect(() => createMemoryReportDocumentStore({ maxPageBytes: 10 }).append(identity.scope, identity.id, identity.version, 0, page())).toThrow(/预算/);
  });
  it("reserves the terminal manifest before creating a document", async () => {
    const reference = createMemoryReportDocumentStore(), building = await reference.create(identity);
    const failure = await reference.fail(identity.scope, identity.id, identity.version, building.revision, cancelled);
    for (const options of [{ maxBytes: failure.bytes - 1 }, { maxManifestBytes: failure.bytes - 1 }]) {
      const store = createMemoryReportDocumentStore(options);
      await expect(store.create(identity)).rejects.toMatchObject({ code: "capacity" });
      expect(await store.read(identity.scope, identity.id)).toBeUndefined();
    }
  });
  it("holds capacity across active documents and releases the reserve on completion", async () => {
    const second = { ...identity, id: "second" };
    const reference = createMemoryReportDocumentStore();
    await reference.create(identity);
    const completed = await reference.complete(identity.scope, identity.id, identity.version, 0);
    await reference.create(second);
    const failed = await reference.fail(second.scope, second.id, second.version, 0, cancelled);

    const store = createMemoryReportDocumentStore({ maxBytes: completed.bytes + failed.bytes });
    await store.create(identity);
    await expect(store.create(second)).rejects.toMatchObject({ code: "capacity" });
    await store.complete(identity.scope, identity.id, identity.version, 0);
    await store.create(second);
    await expect(store.fail(second.scope, second.id, second.version, 0, cancelled)).resolves.toEqual(failed);
  });
  it.each(["append", "metadata", "cancellation"])("retains the committed page and terminalizes at the exact byte limit after %s", async reason => {
    const maxBytes = await onePageFailureCapacity();
    const store = createMemoryReportDocumentStore({ maxBytes }), controller = new AbortController();
    async function* pages() {
      yield page("kept");
      if (reason === "append") yield page("over budget");
      if (reason === "cancellation") controller.abort();
    }
    const metadata = reason === "metadata"
      ? { stats: { rows: 1, pages: 1, cells: 1, durationMs: 1 }, diagnostics: [], revisions: {} }
      : undefined;
    const pending = writeReportDocument(store, { ...identity, pages: pages(), signal: controller.signal, metadata });
    if (reason === "cancellation") await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    else await expect(pending).rejects.toMatchObject({ code: "capacity" });
    const window = await readReportDocumentPages(store, identity);
    expect(window.manifest).toMatchObject({
      state: "failed", revision: 2, pageCount: 1, failure: reason === "cancellation" ? cancelled : generationFailed
    });
    expect(window.manifest.bytes).toBeLessThanOrEqual(maxBytes);
    expect(window.pages).toEqual([page("kept")]);
  });
  it("reconstructs the reservation after a disk restart and permits a bounded custom failure", async () => {
    const maxBytes = await onePageFailureCapacity(), directory = await temporary();
    const store = await openFileReportDocumentStore({ directory, maxBytes });
    try {
      await store.create(identity);
      await store.append(identity.scope, identity.id, identity.version, 0, page("kept"));
    } finally { await store.close(); }
    const reopened = await openFileReportDocumentStore({ directory, maxBytes });
    try {
      const longFailure = { code: "generation", message: "x".repeat(1024) } as const;
      await expect(reopened.fail(identity.scope, identity.id, identity.version, 1, longFailure)).rejects.toMatchObject({ code: "capacity" });
      await expect(reopened.append(identity.scope, identity.id, identity.version, 1, page())).rejects.toMatchObject({ code: "capacity" });
      await expect(reopened.fail(identity.scope, identity.id, identity.version, 1, { code: "generation", message: "custom" })).resolves.toMatchObject({
        state: "failed", revision: 2, failure: { code: "generation", message: "custom" }
      });
      expect(await reopened.readPage(identity.scope, identity.id, identity.version, 0)).toEqual(page("kept"));
    } finally { await reopened.close(); }
  });
  it("reads and completes an existing disk manifest even when its old budget contains no failure reserve", async () => {
    const maxBytes = await onePageFailureCapacity() - 1, directory = await temporary();
    const store = await openFileReportDocumentStore({ directory });
    try {
      await store.create(identity);
      await store.append(identity.scope, identity.id, identity.version, 0, page("kept"));
    } finally { await store.close(); }
    const reopened = await openFileReportDocumentStore({ directory, maxBytes });
    try {
      expect(await reopened.read(identity.scope, identity.id)).toMatchObject({ state: "building", pageCount: 1 });
      expect(await reopened.readPage(identity.scope, identity.id, identity.version, 0)).toEqual(page("kept"));
      await expect(reopened.append(identity.scope, identity.id, identity.version, 1, page())).rejects.toMatchObject({ code: "capacity" });
      await expect(reopened.complete(identity.scope, identity.id, identity.version, 1)).resolves.toMatchObject({ state: "complete", revision: 2 });
      await expect(reopened.remove(identity.scope, identity.id, identity.version)).resolves.toBe(true);
    } finally { await reopened.close(); }
  });
  it("consumes page iterators progressively and cancels without completing partial documents", async () => {
    const store = createMemoryReportDocumentStore(), controller = new AbortController();
    async function* generate() { yield page("first"); controller.abort(); yield page("cancelled"); }
    await expect(writeReportDocument(store, { ...identity, pages: generate(), signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(await store.read(identity.scope, identity.id)).toMatchObject({ state: "failed", pageCount: 1, failure: { code: "cancelled" } });
    await store.remove(identity.scope, identity.id, identity.version);
    const done = await writeReportDocument(store, { ...identity, pages: [page(), page()] });
    expect(done).toMatchObject({ state: "complete", pageCount: 2 });
  });
  it("keeps the original producer error and fails the manifest when iterator cleanup throws", async () => {
    const store = createMemoryReportDocumentStore();
    const original = new Error("producer failed");
    let closed = false;
    const pages: Iterable<PlanPage> = {
      [Symbol.iterator]() {
        let first = true;
        return {
          next() {
            if (!first) throw original;
            first = false;
            return { value: page("committed"), done: false };
          },
          return() {
            closed = true;
            throw new Error("iterator cleanup failed");
          }
        };
      }
    };
    await expect(writeReportDocument(store, { ...identity, pages })).rejects.toBe(original);
    expect(closed).toBe(true);
    expect(await store.read(identity.scope, identity.id)).toMatchObject({ state: "failed", pageCount: 1, revision: 2, failure: { code: "generation" } });
    expect(await store.readPage(identity.scope, identity.id, identity.version, 0)).toEqual(page("committed"));
  });
  it("validates final metadata and rejects malformed pages and unsafe identities", async () => {
    const store = createMemoryReportDocumentStore(); await store.create(identity);
    expect(() => store.append(identity.scope, identity.id, identity.version, 0, { ...page(), pageWidthMm: -1 })).toThrow();
    expect(() => store.create({ ...identity, scope: "" })).toThrow(/scope/);
    await expect(store.readPage(identity.scope, identity.id, identity.version, -1)).rejects.toMatchObject({ code: "input" });
    const metadata = { stats: { rows: 1, pages: 1, cells: 0, durationMs: 1 }, diagnostics: [], revisions: {} };
    await expect(store.complete(identity.scope, identity.id, identity.version, 0, metadata)).rejects.toMatchObject({ code: "input" });
    await store.append(identity.scope, identity.id, identity.version, 0, page());
    expect((await store.complete(identity.scope, identity.id, identity.version, 1, metadata)).metadata).toEqual(metadata);
    await expect(store.complete(identity.scope, identity.id, identity.version, 2)).rejects.toMatchObject({ code: "conflict" });
  });
  it("detects truncated or tampered disk manifests instead of accepting understated capacity", async () => {
    const directory = await temporary(), store = await openFileReportDocumentStore({ directory });
    await writeReportDocument(store, { ...identity, pages: [page()] }); await store.close();
    const file = path.join(folderFor(directory, identity.id), "manifest.json");
    const manifest = JSON.parse(await readFile(file, "utf8")); manifest.bytes = 1; await writeFile(file, JSON.stringify(manifest));
    await expect(openFileReportDocumentStore({ directory })).rejects.toMatchObject({ code: "input" });
    await writeFile(file, "null");
    await expect(openFileReportDocumentStore({ directory })).rejects.toMatchObject({ code: "input" });
    await writeFile(file, "{"); await expect(openFileReportDocumentStore({ directory })).rejects.toThrow();
  });
  it("cancels a waiting producer promptly and fences its late page and stale failure", async () => {
    const store = createMemoryReportDocumentStore(), controller = new AbortController();
    let finish: ((value: IteratorResult<PlanPage>) => void) | undefined;
    const returned = { value: false };
    const pages: AsyncIterable<PlanPage> = { [Symbol.asyncIterator]: () => ({
      next: () => new Promise(resolve => { finish = resolve; }),
      return: async () => { returned.value = true; return { value: undefined, done: true }; }
    }) };
    const result = writeReportDocument(store, { ...identity, pages, signal: controller.signal });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(returned.value).toBe(true);
    finish?.({ value: page("late"), done: false }); await Promise.resolve();
    expect(await store.read(identity.scope, identity.id)).toMatchObject({ state: "failed", pageCount: 0 });
    await expect(store.fail(identity.scope, identity.id, identity.version, 1, { code: "generation", message: "stale" })).rejects.toMatchObject({ code: "conflict" });
    await store.remove(identity.scope, identity.id, identity.version);
    await store.create({ ...identity, version: "query-2" });
    await expect(store.fail(identity.scope, identity.id, identity.version, 0, { code: "generation", message: "stale" })).rejects.toMatchObject({ code: "conflict" });
    expect(await store.read(identity.scope, identity.id)).toMatchObject({ state: "building", version: "query-2" });
  });
  it("records producer failure, bounds windows by bytes and retains authoritative lock ownership", async () => {
    const store = createMemoryReportDocumentStore();
    async function* broken() { yield page(); throw new Error("sensitive SQL details"); }
    await expect(writeReportDocument(store, { ...identity, pages: broken() })).rejects.toThrow(/sensitive/);
    expect(await store.read(identity.scope, identity.id)).toMatchObject({ state: "failed", failure: { code: "generation", message: "报表文档生成失败" } });
    await store.create({ ...identity, id: "window" });
    await store.append(identity.scope, "window", identity.version, 0, page());
    await store.append(identity.scope, "window", identity.version, 1, page());
    const window = await readReportDocumentPages(store, { ...identity, id: "window", maxBytes: new TextEncoder().encode(JSON.stringify(page())).byteLength });
    expect(window.pages).toHaveLength(1); expect(window.nextPage).toBe(1);
    const directory = await temporary(), fileStore = await openFileReportDocumentStore({ directory });
    await fileStore.create(identity);
    const lockFile = path.join(directory, ".document-writer-lock");
    await writeFile(lockFile, JSON.stringify({ pid: process.pid, token: "another-owner" }));
    await expect(fileStore.append(identity.scope, identity.id, identity.version, 0, page())).rejects.toMatchObject({ code: "closed" });
    await fileStore.close(); expect(await readFile(lockFile, "utf8")).toContain("another-owner");
  });
});
