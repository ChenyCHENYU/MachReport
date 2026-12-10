// @vitest-environment node
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { openFileReportJobStore, type FileReportJobStore } from "../server/node-job-store";

const record = {
  scope: "close-audit", id: "one", revision: 1, request: { kind: "export", payload: { value: "persist before shutdown" } },
  status: "queued" as const, createdAt: 1000, updatedAt: 1000, attempt: 0,
};

describe("durable file store shutdown", () => {
  it("all close callers await in-flight writes and ownership release before reopening", async () => {
    const directory = await fs.mkdtemp(path.join(tmpdir(), "report-close-"));
    let store: FileReportJobStore | undefined, reopened: FileReportJobStore | undefined;
    let pending: Promise<boolean> | undefined, firstClose: Promise<void> | undefined;
    try {
      store = await openFileReportJobStore({ directory });
      pending = store.compareAndSwap(record.scope, record.id, null, record);
      firstClose = store.close();
      let firstFinished = false;
      void firstClose.then(() => { firstFinished = true; }, () => undefined);
      const secondClose = store.close();
      await expect(store.read(record.scope, record.id)).rejects.toMatchObject({ code: "closed" });
      await expect(store.compareAndSwap(record.scope, "later", null, { ...record, id: "later" })).rejects.toMatchObject({ code: "closed" });
      await secondClose;
      expect(firstFinished).toBe(true);
      expect(await pending).toBe(true);
      expect(await fs.readdir(directory)).not.toContain(".writer-lock");
      reopened = await openFileReportJobStore({ directory });
      expect(await reopened.read(record.scope, record.id)).toEqual(record);
      await store.close();
      // Repeating close on the old owner must not unlink the new owner's lock.
      await expect(openFileReportJobStore({ directory })).rejects.toMatchObject({ code: "conflict" });
    } finally {
      await pending?.catch(() => undefined);
      await firstClose?.catch(() => undefined);
      await reopened?.close();
      await store?.close().catch(() => undefined);
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("retains a lock-release failure for concurrent and later close callers", async () => {
    const directory = await fs.mkdtemp(path.join(tmpdir(), "report-close-error-"));
    const store = await openFileReportJobStore({ directory });
    const writerLock = path.join(directory, ".writer-lock");
    const releaseError = Object.assign(new Error("lock release denied"), { code: "EACCES" });
    const unlink = fs.unlink.bind(fs);
    const observer = vi.spyOn(fs, "unlink").mockImplementation(async file => {
      if (file === writerLock) throw releaseError;
      await unlink(file);
    });
    try {
      const outcomes = await Promise.allSettled([store.close(), store.close()]);
      expect(outcomes).toEqual([{ status: "rejected", reason: releaseError }, { status: "rejected", reason: releaseError }]);
      await expect(store.close()).rejects.toBe(releaseError);
      await expect(store.read(record.scope, record.id)).rejects.toMatchObject({ code: "closed" });
      expect(await fs.readdir(directory)).toContain(".writer-lock");
      await expect(openFileReportJobStore({ directory })).rejects.toMatchObject({ code: "conflict" });
      expect(observer.mock.calls.filter(([file]) => file === writerLock)).toHaveLength(1);
      expect(await fs.readdir(directory)).toEqual([".writer-lock"]);
    } finally {
      observer.mockRestore();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});
