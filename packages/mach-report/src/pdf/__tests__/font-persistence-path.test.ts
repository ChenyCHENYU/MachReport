// @vitest-environment node
import { readFileSync } from "node:fs";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const persistent = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), remove: vi.fn() }));
vi.mock("../font-persistent-cache", () => ({ readPersistentFont: persistent.read, writePersistentFont: persistent.write, removePersistentFont: persistent.remove }));
const fontBytes = new Uint8Array(readFileSync(new URL("../../../../../examples/minimal/public/fonts/mach-report-demo.otf", import.meta.url)));
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
let fonts: typeof import("../font-loader");
beforeEach(async () => {
  vi.resetModules();
  persistent.read.mockReset().mockResolvedValue(null);
  persistent.write.mockReset().mockResolvedValue(undefined);
  persistent.remove.mockReset().mockResolvedValue(undefined);
  fonts = await import("../font-loader");
});
afterEach(async () => { await fonts.clearFontCache(); vi.unstubAllGlobals(); });

describe("font persistence stays outside the output critical path", () => {
  it("returns a validated cold font while its cache write is still blocked", async () => {
    const started = deferred(), commit = deferred();
    persistent.write.mockImplementation(async () => { started.resolve(); await commit.promise; });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(fontBytes)));
    const loading = fonts.loadFontWithCache("/cold.otf", { strict: true });
    try {
      await started.promise;
      const milestone = await Promise.race([loading.then(() => "font-ready"), nextTurn().then(() => "cache-blocked")]);
      expect(milestone).toBe("font-ready");
      expect(await loading).toEqual(fontBytes);
      expect(fonts.getFontCacheStats().fonts).toBe(1);
    } finally { commit.resolve(); await loading; }
  });

  it("lets a real default PDF export complete before a slow cache commit", async () => {
    const started = deferred(), commit = deferred();
    persistent.write.mockImplementation(async () => { started.resolve(); await commit.promise; });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(fontBytes)));
    const { createDefaultPdfExporter } = await import("../../vue/pdf-exporter");
    const exportPdf = createDefaultPdfExporter({ fontUrl: "/export.otf" });
    let result: Uint8Array | undefined;
    const output = exportPdf({ schemaVersion: "test", pages: [{ pageWidthMm: 80, pageHeightMm: 55, components: [] }] }).then(bytes => { result = bytes; return bytes; });
    try {
      await started.promise;
      await vi.waitFor(() => expect(result).toBeInstanceOf(Uint8Array));
      expect(new TextDecoder().decode(result!.subarray(0, 4))).toBe("%PDF");
      const { PDFDocument } = await import("pdf-lib");
      expect((await PDFDocument.load(result!)).getPageCount()).toBe(1);
    } finally { commit.resolve(); await output; }
  });

  it("deduplicates concurrent loads and pending writes without delaying later memory hits", async () => {
    const started = deferred(), commit = deferred(), bytes = new Uint8Array([1, 2, 3, 4]);
    persistent.write.mockImplementation(async () => { started.resolve(); await commit.promise; });
    const fetcher = vi.fn(async () => new Response(bytes)); vi.stubGlobal("fetch", fetcher);
    const a = fonts.loadFontWithCache("/shared"), b = fonts.loadFontWithCache("/shared");
    try {
      await started.promise;
      const ready = Promise.all([a, b, fonts.loadFontWithCache("/shared")]);
      expect(await Promise.race([ready.then(() => true), nextTurn().then(() => false)])).toBe(true);
      const values = await ready; expect(values[0]).toBe(values[1]); expect(values[1]).toBe(values[2]);
      expect(fetcher).toHaveBeenCalledTimes(1); expect(persistent.write).toHaveBeenCalledTimes(1);
    } finally { commit.resolve(); await Promise.all([a, b]); }
  });

  it("waits for the old pending write before invalidating and loading a repaired generation", async () => {
    const started = deferred(), commit = deferred(), stored = new Map<string, Uint8Array>(), events: string[] = [];
    persistent.read.mockImplementation(async key => stored.get(key) ?? null);
    persistent.write.mockImplementationOnce(async (key, bytes) => { events.push("old-write"); started.resolve(); await commit.promise; stored.set(key, bytes); })
      .mockImplementation(async (key, bytes) => { events.push("fresh-write"); stored.set(key, bytes); });
    persistent.remove.mockImplementation(async key => { events.push("remove"); stored.delete(key); });
    const fetcher = vi.fn().mockImplementationOnce(async () => new Response(new Uint8Array([1]))).mockImplementation(async () => new Response(new Uint8Array([2])));
    vi.stubGlobal("fetch", fetcher);
    const old = fonts.loadFontWithCache("/versioned");
    let fresh: ReturnType<typeof fonts.loadFontWithCache> | undefined, invalidation: Promise<void> | undefined;
    try {
      await started.promise;
      expect(await Promise.race([old.then(() => true), nextTurn().then(() => false)])).toBe(true);
      invalidation = fonts.invalidateFontCache("/versioned");
      fresh = fonts.loadFontWithCache("/versioned");
      await nextTurn(); expect(events).toEqual(["old-write"]); expect(fetcher).toHaveBeenCalledTimes(1);
      commit.resolve(); await invalidation;
      expect(await fresh).toEqual(new Uint8Array([2]));
      expect(await fonts.loadFontWithCache("/versioned")).toEqual(new Uint8Array([2]));
      expect(events).toEqual(["old-write", "remove", "fresh-write"]);
    } finally { commit.resolve(); await Promise.all([old, fresh, invalidation]); }
  });

  it("keeps clear as a barrier to all pending writes and prevents old bytes repopulating storage", async () => {
    const commit = deferred(), stored = new Map<string, Uint8Array>(), events: string[] = [];
    persistent.read.mockImplementation(async key => stored.get(key) ?? null);
    persistent.write.mockImplementation(async (key, bytes) => { events.push(key); await commit.promise; stored.set(key, bytes); });
    persistent.remove.mockImplementation(async key => { if (key === undefined) stored.clear(); else stored.delete(key); });
    const fetcher = vi.fn(async () => new Response(new Uint8Array([3]))); vi.stubGlobal("fetch", fetcher);
    const a = fonts.loadFontWithCache("/a"), b = fonts.loadFontWithCache("/b");
    let clearing: Promise<void> | undefined;
    try {
      await vi.waitFor(() => expect(events).toHaveLength(2));
      expect(await Promise.race([Promise.all([a, b]).then(() => true), nextTurn().then(() => false)])).toBe(true);
      let finished = false; clearing = fonts.clearFontCache().then(() => { finished = true; });
      await nextTurn(); expect(finished).toBe(false); expect(fonts.getFontCacheStats().fonts).toBe(0);
      commit.resolve(); await clearing; expect(stored.size).toBe(0);
      expect(await fonts.loadFontWithCache("/a")).toEqual(new Uint8Array([3]));
      expect(fetcher).toHaveBeenCalledTimes(3);
    } finally { commit.resolve(); await Promise.all([a, b, clearing]); }
  });

  it("does not fail valid font loading or leave rejected write barriers when storage fails", async () => {
    persistent.write.mockRejectedValue(new Error("storage unavailable"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(fontBytes)));
    await expect(fonts.loadFontWithCache("/storage-error.otf", { strict: true })).resolves.toEqual(fontBytes);
    await expect(fonts.invalidateFontCache("/storage-error.otf")).resolves.toBeUndefined();
  });

  it("bounds private pending writes by existing cache budgets and frees capacity after completion", async () => {
    fonts.configureFontCache({ maxFonts: 2, maxBytes: 8, maxFontBytes: 8 });
    const first = deferred(), remaining = deferred();
    persistent.write.mockImplementationOnce(() => first.promise).mockImplementation(() => remaining.promise);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4]))));
    try {
      await Promise.all(["/a", "/b", "/c"].map(url => fonts.loadFontWithCache(url)));
      expect(persistent.write).toHaveBeenCalledTimes(2);
      expect(persistent.write.mock.calls.reduce((sum, [, bytes]) => sum + (bytes as Uint8Array).byteLength, 0)).toBe(8);
      expect(fonts.getFontCacheStats()).toMatchObject({ fonts: 2, bytes: 8 });
      first.resolve(); await nextTurn();
      expect(await fonts.loadFontWithCache("/d")).toEqual(new Uint8Array([1, 2, 3, 4]));
      expect(persistent.write).toHaveBeenCalledTimes(3);
    } finally { first.resolve(); remaining.resolve(); }
  });
});
