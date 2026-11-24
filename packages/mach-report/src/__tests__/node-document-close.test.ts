// @vitest-environment node
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { openFileReportDocumentStore, type FileReportDocumentStore } from "../server/node-document-store";
import { RENDER_PLAN_SCHEMA_VERSION, type PlanPage } from "../schema/render-plan";

const identity = { scope: "close-audit", id: "one", version: "query-1", plan: { schemaVersion: RENDER_PLAN_SCHEMA_VERSION } };
const page: PlanPage = { pageWidthMm: 80, pageHeightMm: 55, components: [{ kind: "text", leftMm: 2, topMm: 2, widthMm: 70, heightMm: 8, text: "persist before shutdown" }] };

describe("file document store shutdown", () => {
  it("all close callers await page persistence and ownership release before reopening", async () => {
    const directory = await fs.mkdtemp(path.join(tmpdir(), "document-close-"));
    let store: FileReportDocumentStore | undefined, reopened: FileReportDocumentStore | undefined;
    let firstClose: Promise<void> | undefined;
    try {
      store = await openFileReportDocumentStore({ directory });
      const manifest = await store.create(identity);
      const pending = store.append(identity.scope, identity.id, identity.version, manifest.revision, page);
      firstClose = store.close();
      let firstFinished = false;
      void firstClose.then(() => { firstFinished = true; }, () => undefined);
      const secondClose = store.close();
      await expect(store.read(identity.scope, identity.id)).rejects.toMatchObject({ code: "closed" });
      await expect(store.create({ ...identity, id: "later" })).rejects.toMatchObject({ code: "closed" });
      await secondClose;
      expect(firstFinished).toBe(true);
      expect((await pending).pageCount).toBe(1);
      expect(await fs.readdir(directory)).not.toContain(".document-writer-lock");
      reopened = await openFileReportDocumentStore({ directory });
      expect((await reopened.read(identity.scope, identity.id))?.pageCount).toBe(1);
      expect(await reopened.readPage(identity.scope, identity.id, identity.version, 0)).toEqual(page);
      await store.close();
      await expect(openFileReportDocumentStore({ directory })).rejects.toMatchObject({ code: "conflict" });
    } finally {
      await firstClose?.catch(() => undefined);
      await reopened?.close();
      await store?.close().catch(() => undefined);
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("does not turn a failed directory release into success on repeated close", async () => {
    const directory = await fs.mkdtemp(path.join(tmpdir(), "document-close-error-"));
    const store = await openFileReportDocumentStore({ directory });
    const releaseError = Object.assign(new Error("document lock release denied"), { code: "EACCES" });
    const unlink = fs.unlink.bind(fs);
    const observer = vi.spyOn(fs, "unlink").mockImplementation(async file => {
      if (file === path.join(directory, ".document-writer-lock")) throw releaseError;
      await unlink(file);
    });
    try {
      const outcomes = await Promise.allSettled([store.close(), store.close()]);
      expect(outcomes).toEqual([{ status: "rejected", reason: releaseError }, { status: "rejected", reason: releaseError }]);
      await expect(store.close()).rejects.toBe(releaseError);
      await expect(store.read(identity.scope, identity.id)).rejects.toMatchObject({ code: "closed" });
      expect(await fs.readdir(directory)).toContain(".document-writer-lock");
      await expect(openFileReportDocumentStore({ directory })).rejects.toMatchObject({ code: "conflict" });
      expect(observer).toHaveBeenCalledTimes(1);
    } finally {
      observer.mockRestore();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});
