/** Node-only streaming data export. Intentionally excluded from the browser /xlsx entry. */
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { setImmediate as yieldToIo } from "node:timers/promises";
import { isWritable, type Writable } from "node:stream";
import ExcelJS from "exceljs";
import { assertOutputActive, forwardOutputAbort, observeOutput, waitForOutput } from "../output/progress";
import { checkedSheetName } from "../output/workbook-sheets";
import type { ListAlignment } from "../layout/list-model";
import { automaticCellAlignment, hasNumericCellFormat } from "../render/cell-style";

export type XlsxRowValue = string | number | boolean | Date | null | undefined;

export interface XlsxStreamColumn<Row> {
  key: keyof Row & string;
  header?: string;
  width?: number;
  numberFormat?: string;
  /** Data alignment. Defaults to auto, centering numeric/date/boolean values. */
  align?: ListAlignment;
  value?: (row: Row, rowIndex: number) => XlsxRowValue;
}

export interface XlsxStreamProgress {
  rowsWritten: number;
  elapsedMs: number;
}

interface XlsxStreamCommonOptions<Row> {
  columns: readonly XlsxStreamColumn<Row>[];
  sheetName?: string;
  signal?: AbortSignal;
  /** Data rows, excluding the header. Excel's hard limit is always enforced. */
  maxRows?: number;
  maxDurationMs?: number;
  /** Yield/check downstream backpressure after each batch (default 256). */
  batchSize?: number;
  onProgress?: (progress: XlsxStreamProgress) => void;
}

export type XlsxStreamOptions<Row> = XlsxStreamCommonOptions<Row> & (
  | { stream: Writable; filename?: never }
  | { filename: string; stream?: never }
);

const MAX_DATA_ROWS = 1_048_575;

function validateOptions<Row>(options: XlsxStreamOptions<Row>) {
  validateDestination(options);
  validateColumns(options.columns);
  const { maxRows = MAX_DATA_ROWS, batchSize = 256, maxDurationMs, sheetName = "Report" } = options;
  checkedSheetName(sheetName, "Invalid XLSX sheetName.");
  positiveInteger(maxRows, "maxRows", MAX_DATA_ROWS);
  positiveInteger(batchSize, "batchSize", MAX_DATA_ROWS);
  if (maxDurationMs !== undefined && (!Number.isFinite(maxDurationMs) || maxDurationMs <= 0 || maxDurationMs > 2_147_483_647)) throw new RangeError("maxDurationMs must be positive and at most 2147483647.");
  return { maxRows, batchSize, maxDurationMs, sheetName };
}

function validateDestination<Row>(options: XlsxStreamOptions<Row>): void {
  if ((options.stream === undefined) === (options.filename === undefined)) throw new TypeError("Provide exactly one explicit XLSX destination: stream or filename.");
  if (options.stream !== undefined && !isWritable(options.stream)) throw new TypeError("XLSX stream must be an open Node writable stream.");
  if (options.filename !== undefined && (typeof options.filename !== "string" || !options.filename || options.filename.includes("\0"))) throw new TypeError("XLSX filename must be a nonempty path without null bytes.");
}

function validateColumns<Row>(columns: readonly XlsxStreamColumn<Row>[]): void {
  if (!columns.length || columns.length > 16_384) throw new RangeError("XLSX requires between 1 and 16384 columns.");
  const keys = new Set<string>();
  for (const column of columns) {
    if (!column.key || keys.has(column.key)) throw new TypeError("XLSX column keys must be nonempty and unique.");
    keys.add(column.key);
    if (column.width !== undefined && (!Number.isFinite(column.width) || column.width <= 0 || column.width > 255)) throw new RangeError("XLSX column width must be greater than 0 and at most 255.");
    if (column.align !== undefined && !["auto", "left", "center", "right", "justify"].includes(column.align)) throw new TypeError("XLSX column align must be auto, left, center, right or justify.");
    checkedValue(column.header ?? column.key);
  }
}

function positiveInteger(value: number, name: string, maximum: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError(`${name} must be an integer between 1 and ${maximum}.`);
}

function checkedValue(value: unknown): XlsxRowValue {
  if (value === undefined || value === null || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))) return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === "string") {
    if (value.length > 32_767 || (value.match(/\n/g)?.length ?? 0) > 253) throw new RangeError("XLSX cell text exceeds Excel's 32767-character or 253-line-feed limit; nothing was truncated.");
    return value;
  }
  throw new TypeError("XLSX values must be finite numbers (safe integers), strings, booleans, valid dates or null. Use strings for large identifiers; formula objects require a separate trusted adapter.");
}

function checkBudget(signal: AbortSignal, startedAt: number, maxDurationMs?: number): void {
  assertOutputActive(signal);
  if (maxDurationMs !== undefined && Date.now() - startedAt > maxDurationMs) throw new RangeError("XLSX export exceeded maxDurationMs.");
}

async function downstreamReady(stream: Writable, signal: AbortSignal): Promise<void> {
  await yieldToIo();
  assertOutputActive(signal);
  if (!stream.writableNeedDrain) return;
  try { await once(stream, "drain", { signal }); }
  catch (error) { assertOutputActive(signal); throw error; }
  assertOutputActive(signal);
}

function configureSheet<Row>(workbook: ExcelJS.stream.xlsx.WorkbookWriter, sheetName: string, columns: readonly XlsxStreamColumn<Row>[]): ExcelJS.Worksheet {
  const sheet = workbook.addWorksheet(sheetName, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = columns.map((column) => ({
    header: column.header ?? column.key, width: column.width ?? 16,
    style: { ...(column.numberFormat ? { numFmt: column.numberFormat } : {}),
      ...(column.align && column.align !== "auto" ? { alignment: { horizontal: column.align } } : {}) }
  }));
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).alignment = { horizontal: "center" };
  sheet.getRow(1).commit();
  return sheet;
}

interface AutomaticRowAlignment {
  numericBlank: boolean;
  left: Partial<ExcelJS.Alignment>;
  center: Partial<ExcelJS.Alignment>;
}
function automaticRowAlignments<Row>(columns: readonly XlsxStreamColumn<Row>[]): Array<AutomaticRowAlignment | undefined> {
  const left: Partial<ExcelJS.Alignment> = { horizontal: "left" }, center: Partial<ExcelJS.Alignment> = { horizontal: "center" };
  return columns.map(column => column.align && column.align !== "auto" ? undefined : {
    numericBlank: hasNumericCellFormat(column.numberFormat), left, center
  });
}
function commitDataRow(sheet: ExcelJS.Worksheet, values: XlsxRowValue[], alignments: Array<AutomaticRowAlignment | undefined>): void {
  const row = sheet.addRow(values);
  alignments.forEach((alignment, index) => {
    const value = values[index];
    if (!alignment || value == null && !alignment.numericBlank) return;
    row.getCell(index + 1).alignment = alignment[automaticCellAlignment(value, value == null && alignment.numericBlank)];
  });
  row.commit();
}

function rowIterator<Row>(rows: AsyncIterable<Row> | Iterable<Row>): AsyncIterator<Row> | Iterator<Row> {
  return Symbol.asyncIterator in rows ? rows[Symbol.asyncIterator]() : rows[Symbol.iterator]();
}

function closeIterator<Row>(iterator: AsyncIterator<Row> | Iterator<Row>): void {
  try { void Promise.resolve(iterator.return?.()).catch(() => { /* upstream cleanup must not replace the export failure */ }); }
  catch { /* A provider may also throw synchronously from return(). */ }
}

function watchDestination(destination: Writable, controller: AbortController): (completed: boolean) => void {
  // The host can end a response with a clean "finish" before ExcelJS has sent the ZIP trailer.
  let archive: NodeJS.ReadableStream | undefined;
  let archiveEnded = false;
  const markEnded = () => { archiveEnded = true; };
  const trackArchive = (source: NodeJS.ReadableStream) => {
    archive = source;
    source.prependOnceListener("end", markEnded);
  };
  const failed = (error: Error) => controller.abort(error);
  const closed = () => {
    if (archiveEnded && destination.writableFinished) return;
    const error = new Error("XLSX destination closed before the workbook was written.");
    failed(Object.assign(error, { code: "ERR_STREAM_PREMATURE_CLOSE" }));
  };
  destination.once("pipe", trackArchive);
  destination.once("finish", closed);
  destination.once("close", closed);
  destination.on("error", failed);
  return completed => {
    archive?.removeListener("end", markEnded);
    destination.removeListener("pipe", trackArchive);
    destination.removeListener("finish", closed);
    destination.removeListener("close", closed);
    if (!completed) destination.destroy();
    // File open can fail after cancellation. Keep the error observer until close.
    if (!completed && !destination.closed) destination.once("close", () => destination.removeListener("error", failed));
    else destination.removeListener("error", failed);
  };
}

/**
 * Commits each source row directly to ExcelJS WorkbookWriter. No RenderPlan, full row array,
 * Workbook or Buffer is retained. Alignment variants are reused; shared strings are disabled.
 * Destination is ended by the writer. An abort/error leaves a partial, unusable XLSX file.
 */
export async function writeRowsToXlsx<Row extends object>(rows: AsyncIterable<Row> | Iterable<Row>, options: XlsxStreamOptions<Row>): Promise<XlsxStreamProgress> {
  const { maxRows, batchSize, maxDurationMs, sheetName } = validateOptions(options);
  assertOutputActive(options.signal);
  const iterator = rowIterator(rows);
  const controller = new AbortController();
  const stopForwarding = forwardOutputAbort(options.signal, controller);
  const deadline = maxDurationMs === undefined ? undefined : setTimeout(() => controller.abort(new RangeError("XLSX export exceeded maxDurationMs.")), maxDurationMs);
  const startedAt = Date.now();
  const destination = options.stream ?? createWriteStream(options.filename!);
  const releaseDestination = watchDestination(destination, controller);
  let rowsWritten = 0;
  let completed = false;
  try {
    assertOutputActive(controller.signal);
    if (destination.destroyed || destination.writableEnded) throw new Error("XLSX destination must be an open writable stream.");
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: destination, useStyles: true, useSharedStrings: false });
    const sheet = configureSheet(workbook, sheetName, options.columns);
    const alignments = automaticRowAlignments(options.columns);
    // A streaming file has a fixed header. Keep its projections when the host reorders or edits columns.
    const readers = options.columns.map(column => {
      const { key, value } = column;
      return value ? value.bind(column) : (row: Row) => row[key];
    });
    while (true) {
      checkBudget(controller.signal, startedAt, maxDurationMs);
      const next = await waitForOutput(iterator.next(), controller.signal);
      assertOutputActive(controller.signal);
      if (next.done) break;
      if (rowsWritten >= maxRows) throw new RangeError("XLSX export exceeded maxRows; no rows were silently omitted.");
      const values = readers.map(read => checkedValue(read(next.value, rowsWritten)));
      commitDataRow(sheet, values, alignments);
      rowsWritten++;
      if (rowsWritten % batchSize === 0) {
        await downstreamReady(destination, controller.signal);
        observeOutput(() => options.onProgress?.({ rowsWritten, elapsedMs: Date.now() - startedAt }));
      }
    }
    checkBudget(controller.signal, startedAt, maxDurationMs);
    sheet.commit();
    await waitForOutput(workbook.commit(), controller.signal);
    assertOutputActive(controller.signal);
    completed = true;
    const result = { rowsWritten, elapsedMs: Date.now() - startedAt };
    observeOutput(() => options.onProgress?.({ ...result }));
    return result;
  } finally {
    clearTimeout(deadline);
    stopForwarding();
    releaseDestination(completed);
    if (!completed) closeIterator(iterator);
  }
}
