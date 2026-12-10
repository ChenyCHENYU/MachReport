// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let writePersistentFont: typeof import("../font-persistent-cache")["writePersistentFont"];
beforeEach(async () => { vi.resetModules(); ({ writePersistentFont } = await import("../font-persistent-cache")); });
afterEach(() => vi.unstubAllGlobals());

/** Real persistent writer with only the asynchronous database boundary controlled. */
function databaseGate() {
  let open!: () => void, persisted: { bytes: Uint8Array; accessedAt: number } | undefined;
  const transaction = { error: undefined as unknown, oncomplete: undefined as (() => void) | undefined, onerror: undefined as (() => void) | undefined,
    objectStore: () => store };
  const store = { delete() {}, put(value: { bytes: Uint8Array; accessedAt: number }) {
    persisted = structuredClone(value); queueMicrotask(() => transaction.oncomplete?.());
  }, openCursor() {
    const request = { result: null, onsuccess: undefined as (() => void) | undefined };
    queueMicrotask(() => { try { request.onsuccess?.(); } catch (cause) { transaction.error = cause; transaction.onerror?.(); } });
    return request;
  } };
  const close = vi.fn();
  const request = { result: { transaction: () => transaction, close }, onsuccess: undefined as (() => void) | undefined };
  vi.stubGlobal("indexedDB", { open: () => { open = () => request.onsuccess?.(); return request; } });
  return { release: () => open(), stored: () => persisted, close };
}

describe("private persistent font snapshots", () => {
  it.each(["mutation", "transfer"] as const)("isolates bytes from caller %s while IndexedDB is opening", async change => {
    const database = databaseGate(), bytes = new Uint8Array([1, 2, 3, 4]);
    const writing = writePersistentFont("/owned.otf", bytes);
    if (change === "mutation") bytes.fill(9);
    else structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
    database.release(); await writing;
    expect(database.stored()?.bytes).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(database.close).toHaveBeenCalledOnce();
  });

  it("avoids snapshot allocation in Node without a persistent database", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const bytes = new Uint8Array([1, 2, 3]), copy = vi.spyOn(bytes, "slice");
    await writePersistentFont("/memory-only", bytes);
    expect(copy).not.toHaveBeenCalled();
  });
});
