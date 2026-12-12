// @vitest-environment node
import { Writable } from "node:stream";
import { setImmediate as yieldToIo, setTimeout as delay } from "node:timers/promises";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
import { writeRowsToXlsx, type XlsxStreamColumn, type XlsxStreamProgress } from "../node";

function collectedStream() {
  const chunks: Buffer[] = [];
  const stream = new Writable({ write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } });
  return { stream, buffer: () => Buffer.concat(chunks) };
}

describe("Node streaming XLSX data writer", () => {
  it("keeps the final receipt independent of mutable progress events", async () => {
    const output = collectedStream();
    const onProgress = vi.fn((event: XlsxStreamProgress) => {
      event.rowsWritten = -1;
      event.elapsedMs = -1;
    });
    const options = { stream: output.stream, columns: [{ key: "id" as const }], onProgress };
    const receipt = await writeRowsToXlsx([{ id: 1 }, { id: 2 }], options);
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(onProgress.mock.contexts[0]).toBe(options);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Uint8Array.from(output.buffer()).buffer);
    expect(receipt.rowsWritten).toBe(workbook.worksheets[0]!.rowCount - 1);
    expect(receipt.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it("keeps each value under its original header when the host reconfigures columns mid-stream", async () => {
    type Row = { heat: string; tonnes: number };
    const heat: XlsxStreamColumn<Row> = { key: "heat", header: "Heat" };
    const tonnes: XlsxStreamColumn<Row> = { key: "tonnes", header: "Weight", value: row => row.tonnes };
    const columns = [heat, tonnes];
    async function* source() {
      yield { heat: "A", tonnes: 5 };
      heat.key = "tonnes";
      tonnes.value = () => -1;
      columns.reverse();
      yield { heat: "B", tonnes: 7 };
    }
    const output = collectedStream();
    await writeRowsToXlsx(source(), { stream: output.stream, columns });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Uint8Array.from(output.buffer()).buffer);
    const sheet = workbook.worksheets[0]!;
    expect(sheet.getColumn(1).values.slice(1)).toEqual(["Heat", "A", "B"]);
    expect(sheet.getColumn(2).values.slice(1)).toEqual(["Weight", 5, 7]);
  });

  it("consumes an async source and creates real typed Excel rows while reporting batches", async () => {
    const output = collectedStream();
    const progress: number[] = [];
    async function* source() {
      for (let index = 0; index < 1200; index++) yield { id: String(index).padStart(5, "0"), amount: index, note: "=SUM(A1:A2)" };
    }
    const result = await writeRowsToXlsx(source(), { stream: output.stream, columns: [{ key: "id", header: "Heat" }, { key: "amount", numberFormat: "0.00" }, { key: "note" }], batchSize: 200, onProgress: ({ rowsWritten }) => progress.push(rowsWritten) });
    expect(result.rowsWritten).toBe(1200);
    expect(progress).toEqual([200, 400, 600, 800, 1000, 1200, 1200]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Uint8Array.from(output.buffer()).buffer);
    const sheet = workbook.getWorksheet(1)!;
    expect(sheet.rowCount).toBe(1201);
    expect(sheet.getCell("A2").value).toBe("00000");
    expect(sheet.getCell("B2").value).toBe(0);
    expect(sheet.getCell("B1201").value).toBe(1199);
    expect(sheet.getCell("B2").numFmt).toBe("0.00");
    expect(sheet.getCell("A1").alignment.horizontal).toBe("center");
    expect(sheet.getCell("A2").alignment.horizontal).toBe("left");
    expect(sheet.getCell("B2").alignment.horizontal).toBe("center");
    expect(sheet.getCell("C2").type).toBe(ExcelJS.ValueType.String);
    expect(sheet.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
  });

  it("keeps automatic per-row types and explicit column alignment in real streaming output", async () => {
    const output = collectedStream(), date = new Date("2026-11-11T00:00:00Z");
    const source = [{ value: 0, flag: false, date, right: 1, left: 2, blank: null }, { value: "001", flag: true, date, right: 3, left: 4, blank: 0 }];
    await writeRowsToXlsx(source, { stream: output.stream, columns: [
      { key: "value" }, { key: "flag", align: "auto" }, { key: "date", numberFormat: "yyyy-mm-dd" },
      { key: "right", align: "right" }, { key: "left", align: "left" }, { key: "blank", numberFormat: "0.000" }
    ] });
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(Uint8Array.from(output.buffer()).buffer);
    const sheet = workbook.worksheets[0]!;
    expect([1, 2, 3, 4, 5, 6].map(index => sheet.getCell(2, index).alignment.horizontal)).toEqual(["center", "center", "center", "right", "left", "center"]);
    expect(sheet.getCell("A3").alignment.horizontal).toBe("left"); expect(sheet.getCell("A3").value).toBe("001");
    expect(sheet.getCell("A2").value).toBe(0); expect(sheet.getCell("B2").value).toBe(false);
    expect((sheet.getCell("C2").value as Date).toISOString()).toBe(date.toISOString());
    expect(sheet.getCell("F3").value).toBe(0); expect(sheet.getCell("F3").numFmt).toBe("0.000");
  });

  it.each(["bogus", null, 5])("rejects invalid alignment %s before taking a source row or writing bytes", async align => {
    const output = collectedStream(); let reads = 0;
    function* source() { reads++; yield { id: 1 }; }
    const column = { key: "id", align } as unknown as XlsxStreamColumn<{ id: number }>;
    await expect(writeRowsToXlsx(source(), { stream: output.stream, columns: [column] })).rejects.toThrow("align");
    expect(reads).toBe(0); expect(output.buffer().length).toBe(0);
    output.stream.destroy();
  });

  it.each(["History", "'Daily", "Daily'", "A\u0000B"])("rejects a non-roundtrippable sheet name %j before writing", async sheetName => {
    const output = collectedStream();
    const source = vi.fn(function* () { yield { id: 1 }; });
    await expect(writeRowsToXlsx({ [Symbol.iterator]: source }, { stream: output.stream, sheetName, columns: [{ key: "id" }] }))
      .rejects.toThrow("sheetName");
    expect(source).not.toHaveBeenCalled();
    expect(output.buffer()).toHaveLength(0);
    output.stream.destroy();
  });

  it("supports explicit file destinations and value projection without changing the source", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mach-stream-"));
    try {
      const filename = join(directory, "report.xlsx");
      const rows = [{ value: 12.5 }];
      await writeRowsToXlsx(rows, { filename, sheetName: "Daily", columns: [{ key: "value", value: (row) => row.value * 2 }] });
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Uint8Array.from(await readFile(filename)).buffer);
      expect(workbook.getWorksheet("Daily")!.getCell("A2").value).toBe(25);
      expect(rows).toEqual([{ value: 12.5 }]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("rejects row budget overflow, destroys incomplete output and closes the source", async () => {
    const output = collectedStream();
    let closed = false;
    async function* source() { try { yield { id: 1 }; yield { id: 2 }; } finally { closed = true; } }
    await expect(writeRowsToXlsx(source(), { stream: output.stream, columns: [{ key: "id" }], maxRows: 1 })).rejects.toThrow("maxRows");
    expect(output.stream.destroyed).toBe(true);
    expect(closed).toBe(true);
  });

  it("keeps the validated row and batch limits while a shared configuration changes", async () => {
    const { stream } = collectedStream();
    const batches: number[] = [];
    const options = {
      stream, columns: [{ key: "id" as const }], batchSize: 1, maxRows: 2,
      onProgress({ rowsWritten }: XlsxStreamProgress) {
        batches.push(rowsWritten);
        options.batchSize = 10;
        options.maxRows = 10;
      }
    };
    await expect(writeRowsToXlsx([{ id: 1 }, { id: 2 }, { id: 3 }], options)).rejects.toThrow("maxRows");
    expect(batches).toEqual([1, 2]);
    expect(stream.destroyed).toBe(true);
  });

  it("cancels a pending source read promptly even when a provider ignores the signal", async () => {
    const controller = new AbortController();
    const output = collectedStream();
    const source: AsyncIterable<{ id: number }> = { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) };
    const pending = writeRowsToXlsx(source, { stream: output.stream, signal: controller.signal, columns: [{ key: "id" }] });
    controller.abort(new Error("cancelled by caller"));
    await expect(pending).rejects.toThrow("cancelled by caller");
    expect(output.stream.destroyed).toBe(true);
  });

  it("enforces a wall-clock budget while waiting for upstream data", async () => {
    const output = collectedStream();
    const source: AsyncIterable<{ id: number }> = { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) };
    await expect(writeRowsToXlsx(source, { stream: output.stream, maxDurationMs: 20, columns: [{ key: "id" }] })).rejects.toThrow("maxDurationMs");
    expect(output.stream.destroyed).toBe(true);
  });

  it.each([NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, { formula: "1+1" }, "x".repeat(32_768)])("rejects invalid or oversized cells without truncation", async (value) => {
    const output = collectedStream();
    await expect(writeRowsToXlsx([{ value }], { stream: output.stream, columns: [{ key: "value" }] })).rejects.toThrow();
    expect(output.stream.destroyed).toBe(true);
  });

  it("propagates a failing downstream stream instead of returning a success result", async () => {
    const stream = new Writable({ write(_chunk, _encoding, callback) { callback(new Error("disk unavailable")); } });
    const rows = Array.from({ length: 300 }, (_, id) => ({ id }));
    await expect(writeRowsToXlsx(rows, { stream, columns: [{ key: "id" }], batchSize: 1 })).rejects.toThrow("disk unavailable");
  });

  it.each(["source", "finalize"])("rejects a destination ended by its owner during %s, even with a clean finish", async stage => {
    const { stream } = collectedStream();
    const controller = new AbortController();
    const returned = vi.fn(async () => ({ done: true as const, value: undefined }));
    let reads = 0;
    const rows: AsyncIterable<{ id: number }> = {
      [Symbol.asyncIterator]: () => ({
        async next() {
          if (++reads === 1) return { done: false, value: { id: 1 } };
          stream.end();
          if (stage === "source") return new Promise(() => {});
          return { done: true, value: undefined };
        },
        return: returned
      })
    };
    const outcome = writeRowsToXlsx(rows, { stream, signal: controller.signal, columns: [{ key: "id" }], batchSize: 1 })
      .then(() => "success", error => error as Error);
    try {
      expect(await Promise.race([outcome, delay(500, "pending", { ref: false })])).toMatchObject({ code: "ERR_STREAM_PREMATURE_CLOSE" });
      expect(stream.writableFinished).toBe(true);
      expect(returned).toHaveBeenCalledExactlyOnceWith();
    } finally {
      controller.abort();
      await outcome;
    }
  });

  it.each(["source", "drain", "finalize"])("rejects a silent destination close while waiting for %s", async (stage) => {
    let notifyBlocked!: () => void;
    const blocked = new Promise<void>(resolve => { notifyBlocked = resolve; });
    const destination = new Writable({
      highWaterMark: 1,
      write(_chunk, _encoding, callback) {
        if (stage === "drain") notifyBlocked();
        else callback();
      },
      final(callback) {
        if (stage === "finalize") notifyBlocked();
        else callback();
      }
    });
    const once = vi.spyOn(destination, "once");
    const drainWaiters = () => once.mock.calls.filter(([event]) => event === "drain").map(([, listener]) => listener);
    let reads = 0;
    const returned = vi.fn(async () => ({ done: true as const, value: undefined }));
    const rows: AsyncIterable<{ id: number }> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          reads++;
          if (stage === "source") { notifyBlocked(); return new Promise(() => {}); }
          if (stage === "finalize" && reads > 1) return { done: true, value: undefined };
          return { done: false, value: { id: reads } };
        },
        return: returned
      })
    };
    const controller = new AbortController();
    const outcome = writeRowsToXlsx(rows, { stream: destination, signal: controller.signal, columns: [{ key: "id" }], batchSize: 1 })
      .then(() => "success", error => error as Error);
    try {
      await blocked;
      if (stage === "drain") {
        for (let turn = 0; turn < 10 && !drainWaiters().length; turn++) await yieldToIo();
        expect(drainWaiters()).not.toHaveLength(0);
      }
      const readsAtClose = reads;
      destination.destroy();
      expect(await Promise.race([outcome, delay(500, "pending", { ref: false })])).toMatchObject({ code: "ERR_STREAM_PREMATURE_CLOSE" });
      expect(destination.writableFinished).toBe(false);
      expect(reads).toBe(readsAtClose);
      expect(returned).toHaveBeenCalledExactlyOnceWith();
      expect(drainWaiters().every(listener => !destination.listeners("drain").includes(listener))).toBe(true);
    } finally {
      controller.abort();
      destination.destroy();
      await outcome;
      once.mockRestore();
    }
  });

  it("a throwing upstream cleanup does not replace a row-budget failure", async () => {
    const output = collectedStream();
    const source: Iterable<{ id: number }> = { [Symbol.iterator]: () => ({ next: () => ({ value: { id: 1 }, done: false }), return: () => { throw new Error("cleanup failed"); } }) };
    await expect(writeRowsToXlsx(source, { stream: output.stream, columns: [{ key: "id" }], maxRows: 1 })).rejects.toThrow("maxRows");
  });

  it("pauses source consumption behind a genuinely blocked destination and resumes to a complete workbook", async () => {
    let release: (() => void) | undefined, notifyWrite: () => void;
    const firstWrite = new Promise<void>(resolve => { notifyWrite = resolve; });
    const chunks: Buffer[] = [];
    const destination = new Writable({ highWaterMark: 1, write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      if (!release) { release = callback; notifyWrite(); } else callback();
    } });
    let reads = 0;
    function* source() { for (let id = 0; id < 500; id++) { reads++; yield { id }; } }
    const controller = new AbortController();
    const pending = writeRowsToXlsx(source(), { stream: destination, signal: controller.signal, columns: [{ key: "id" }], batchSize: 1 });
    const settled = pending.then(() => undefined, () => undefined);
    try {
      await firstWrite; await yieldToIo();
      expect(destination.writableNeedDrain).toBe(true);
      const heldReads = reads; await yieldToIo();
      expect(reads).toBe(heldReads); expect(reads).toBeLessThan(500);
      release!();
      expect((await pending).rowsWritten).toBe(500);
      expect(destination.writableFinished).toBe(true);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Uint8Array.from(Buffer.concat(chunks)).buffer);
      expect(workbook.worksheets[0]!.rowCount).toBe(501);
      expect(workbook.worksheets[0]!.getCell("A2").value).toBe(0);
      expect(workbook.worksheets[0]!.getCell("A501").value).toBe(499);
    } finally { controller.abort(); destination.destroy(); await settled; }
  });

  it("cancels while waiting for drain without reading later rows and detaches the stalled drain listener", async () => {
    let notifyWrite: () => void;
    const firstWrite = new Promise<void>(resolve => { notifyWrite = resolve; });
    const destination = new Writable({ highWaterMark: 1, write(_chunk, _encoding, _callback) { notifyWrite(); } });
    const existingDrainObserver = () => undefined;
    destination.on("drain", existingDrainObserver);
    const once = vi.spyOn(destination, "once");
    const drainWaiters = () => once.mock.calls.filter(([event]) => event === "drain").map(([, listener]) => listener);
    const controller = new AbortController();
    let reads = 0, closed = false;
    function* source() { try { for (let id = 0; id < 500; id++) { reads++; yield { id }; } } finally { closed = true; } }
    const pending = writeRowsToXlsx(source(), { stream: destination, signal: controller.signal, columns: [{ key: "id" }], batchSize: 1 });
    // Attach the rejection observer before sending cancellation; assertions stay awaited below.
    const outcome = pending.then(() => undefined, error => error as Error);
    try {
      await firstWrite;
      // Observe actual one-shot waits rather than assuming Node's pipe listener count.
      for (let turn = 0; turn < 10 && !drainWaiters().length; turn++) await yieldToIo();
      expect(destination.writableNeedDrain).toBe(true);
      const waitingListeners = drainWaiters();
      expect(waitingListeners.length).toBeGreaterThan(0);
      expect(waitingListeners.every(listener => destination.listeners("drain").includes(listener))).toBe(true);
      const heldReads = reads; controller.abort(new Error("cancel blocked drain"));
      expect(await outcome).toMatchObject({ message: "cancel blocked drain" }); await yieldToIo();
      expect(reads).toBe(heldReads); expect(reads).toBeLessThan(500);
      expect(closed).toBe(true); expect(destination.destroyed).toBe(true);
      const remainingListeners = destination.listeners("drain");
      expect(waitingListeners.every(listener => !remainingListeners.includes(listener))).toBe(true);
      expect(remainingListeners).toContain(existingDrainObserver);
    } finally { controller.abort(); await outcome; destination.destroy(); once.mockRestore(); }
  });

});
