import { appendPreparedDiagnostics, matchingDiagnosticSummary, validReportDiagnosticLocation } from "./diagnostics";
import { hasValidDataExplanation } from "../source/data-explanation";
import { snapshotReportJson } from "../schema/json-snapshot";
import type { PreparedReport, ReportPdfFontOptions, ReportRuntimeBudget, ReportRuntimeExportInput, ReportRuntimePreparedExportInput } from "./types";
import { ReportSourceError } from "../source/report-source";
import { portableSha256Hex } from "./sha256";
import { assertBudget, ReportRuntimeError, throwIfAborted } from "./control";
import { snapshotAdditionalSheets, snapshotSheetNames } from "../output/workbook-sheets";

/** Encoding settings are scalar declarations; capture them before any async boundary. */
export function snapshotXlsxOptions(options: ReportRuntimeExportInput["xlsx"]): ReportRuntimeExportInput["xlsx"] {
  return options && { ...options, sheetNames: snapshotSheetNames(options.sheetNames), additionalSheets: snapshotAdditionalSheets(options.additionalSheets) };
}

/** Runtime cell work includes supplemental sheets; source-row and RenderPlan stats keep their meanings. */
export function assertPreparedOutputBudget(input: ReportRuntimePreparedExportInput, budget: ReportRuntimeBudget): void {
  if (input.format !== "xlsx") return;
  const additionalCells = input.xlsx?.additionalSheets?.reduce((sum, sheet) => sum + sheet.rows.reduce((count, row) => count + row.length, 0), 0) ?? 0;
  assertBudget(budget, "maxCells", input.prepared.stats.cells + additionalCells);
}

export function snapshotPdfFonts(pdf?: ReportPdfFontOptions): ReportPdfFontOptions | undefined {
  if (!pdf) return;
  // Preserve shared face identity only inside this private capture; never cache host bytes across requests.
  const copies = new WeakMap<Uint8Array | ArrayBuffer, Uint8Array>();
  const copy = (source: Uint8Array | ArrayBuffer): Uint8Array => {
    if (!(source instanceof Uint8Array) && !(source instanceof ArrayBuffer)) throw new ReportSourceError("validate", "字体应为 Uint8Array 或 ArrayBuffer");
    if (source.byteLength > 32_000_000) throw new ReportRuntimeError("budget", "单份字体超过 32 MB", "$.pdf");
    const retained = copies.get(source);
    if (retained) return retained;
    const bytes = new Uint8Array(source instanceof Uint8Array ? source : new Uint8Array(source));
    copies.set(source, bytes);
    return bytes;
  };
  if (pdf.customFontFaces) {
    const faces = pdf.customFontFaces;
    return { customFontName: pdf.customFontName, customFontFaces: { regular: copy(faces.regular), ...(faces.bold ? { bold: copy(faces.bold) } : {}), ...(faces.italic ? { italic: copy(faces.italic) } : {}), ...(faces.boldItalic ? { boldItalic: copy(faces.boldItalic) } : {}) } };
  }
  return { customFontName: pdf.customFontName, ...(pdf.customFontBytes ? { customFontBytes: copy(pdf.customFontBytes) } : {}) };
}

export function reportFontFingerprint(pdf?: ReportPdfFontOptions): string | undefined {
  const faces = pdf?.customFontFaces ?? (pdf?.customFontBytes ? { regular: pdf.customFontBytes } : undefined);
  if (!faces) return;
  const hashes = new WeakMap<Uint8Array | ArrayBuffer, string>();
  const entries = (["regular", "bold", "italic", "boldItalic"] as const).map(name => {
    const source = faces[name];
    if (!source) return [name, null];
    const bytes = source instanceof Uint8Array ? source : new Uint8Array(source);
    if (bytes.byteLength > 32_000_000) throw new ReportRuntimeError("budget", "单份字体超过 32 MB", "$.pdf");
    let hash = hashes.get(source);
    if (hash === undefined) { hash = portableSha256Hex(bytes); hashes.set(source, hash); }
    return [name, hash];
  });
  return portableSha256Hex(new TextEncoder().encode(JSON.stringify(entries)));
}

// Only a fresh private capture can mint a one-use handoff. Public prepare() results are never registered.
const preparedHandoffs = new WeakMap<PreparedReport, number>();
/** Internal closure owns its captured object; callers never brand an arbitrary host-owned plan. */
export function capturePreparedHandoff(input: PreparedReport, maxBytes: number, signal?: AbortSignal): { prepared: PreparedReport; forward(): PreparedReport } {
  const prepared = snapshotPreparedReport(input, maxBytes, signal);
  let available = true;
  return { prepared, forward() {
    if (!available) throw new Error("报表快照只能交接一次");
    available = false; preparedHandoffs.set(prepared, maxBytes); return prepared;
  } };
}

/** No accessors, host prototypes, sparse arrays or cycles enter an immutable output snapshot. */
export function snapshotPreparedReport(input: PreparedReport, maxBytes: number, signal?: AbortSignal): PreparedReport {
  throwIfAborted(signal);
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new ReportRuntimeError("budget", "快照预算应为正安全整数", "$.budget.maxPreparedBytes");
  const handedBudget = preparedHandoffs.get(input);
  preparedHandoffs.delete(input);
  if (handedBudget !== undefined && handedBudget <= maxBytes) return input;
  // A JSON value contributes at least one serialized byte. Prepared reports use their explicit
  // byte budget rather than a generic property-count cap that rejects ordinary styled wide grids.
  const snapshot = snapshotReportJson(input, { maxBytes, maxNodes: maxBytes, check: () => throwIfAborted(signal),
    error: (code, message) => code === "budget" ? new ReportRuntimeError("budget", message, "$.budget.maxPreparedBytes") : new ReportSourceError("validate", message)
  });
  validatePreparedMetadata(snapshot);
  return snapshot;
}

export function validPreparedSources(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  const indexes = new Set<number>();
  return value.every(source => {
    if (!source || typeof source !== "object" || Array.isArray(source)) return false;
    if (typeof source.reportId !== "string" || !source.reportId.trim() || !Number.isSafeInteger(source.reportIndex) || source.reportIndex < 0 || indexes.has(source.reportIndex)) return false;
    if (typeof source.reportScope !== "string" || !source.reportScope.trim() || source.reportScope.length > 4096) return false;
    if (source.revision !== undefined && typeof source.revision !== "string" || source.sourceToken !== undefined && typeof source.sourceToken !== "string") return false;
    indexes.add(source.reportIndex); return true;
  });
}
export function validatePreparedMetadata(snapshot: PreparedReport): void {
  if (!validPreparedSources(snapshot.sources)) throw new ReportSourceError("validate", "准备结果来源清单无效");
  if (!snapshot?.stats || ["rows", "pages", "cells"].some(key => !Number.isSafeInteger(snapshot.stats[key as "rows"]) || snapshot.stats[key as "rows"] < 0) || !Number.isFinite(snapshot.stats.durationMs) || snapshot.stats.durationMs < 0) throw new ReportSourceError("validate", "准备结果统计无效");
  if (!Array.isArray(snapshot.diagnostics) || snapshot.diagnostics.some(entry => !entry || typeof entry.code !== "string" || typeof entry.message !== "string" || !["info", "warning", "error"].includes(entry.severity) || !hasValidDataExplanation(entry) || !validReportDiagnosticLocation(entry))) throw new ReportSourceError("validate", "准备结果诊断无效");
  if (snapshot.diagnosticSummary !== undefined && !matchingDiagnosticSummary(snapshot.diagnosticSummary, snapshot.diagnostics)) throw new ReportSourceError("validate", "准备结果诊断摘要无效");
  if (!snapshot.revisions || typeof snapshot.revisions !== "object" || Array.isArray(snapshot.revisions) || Object.values(snapshot.revisions).some(value => !value || typeof value !== "object" || value.revision !== undefined && typeof value.revision !== "string" || value.sourceToken !== undefined && typeof value.sourceToken !== "string")) throw new ReportSourceError("validate", "准备结果修订无效");
  if (snapshot.layout && (!["heuristic", "provided", "font-bytes"].includes(snapshot.layout.textMetrics) || snapshot.layout.fontFingerprint !== undefined && !/^[a-f0-9]{64}$/.test(snapshot.layout.fontFingerprint))) throw new ReportSourceError("validate", "准备结果字体度量标识无效");
}

export function checkPreparedFont(input: ReportRuntimePreparedExportInput): void {
  if (input.layoutPolicy !== undefined && !["verify", "preserve"].includes(input.layoutPolicy)) throw new ReportSourceError("validate", "无效的 layoutPolicy");
  if (input.format !== "pdf") return;
  if (input.layoutPolicy === "preserve" && !input.prepared.layout?.fontFingerprint) {
    appendPreparedDiagnostics(input.prepared, [{ code: "prepared-layout-preserved", severity: "info", message: "显式保持现有分页与几何；未验证排版字体身份，实际 PDF 输出仍遵循 fidelity 校验。" }]);
    return;
  }
  const expected = input.prepared.layout?.fontFingerprint, actual = reportFontFingerprint(input.pdf);
  if (expected === actual && (expected !== undefined || input.prepared.layout?.textMetrics === "heuristic" && !actual)) return;
  const message = "已准备计划的字体度量无法与本次 PDF 字体确认一致；保持现有分页，未重新查询或排版。请在 prepare 和 exportPrepared 提供相同字体字节。";
  if (input.fidelity === "strict") throw new ReportSourceError("validate", message);
  appendPreparedDiagnostics(input.prepared, [{ code: "prepared-font-metrics", severity: "warning", message }]);
}
