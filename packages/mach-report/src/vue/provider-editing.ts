import type { ReportCellEdit, ReportEditBatch, ReportEditResult, ReportProvider, ReportDiagnostic, ReportSaveResult, ReportQuerySource } from "@agile-team/mach-report";
import { ReportCellEditError } from "@agile-team/mach-report";
import type { ReportEditOperation, ReportEditingOptions } from "./editing";
import { MachReportError } from "./errors";
import { cloneReportSnapshot } from "./snapshot";
import { assertProviderSaveResult } from "./provider-save-result";
import { observeOutput } from "../output/progress";
import { attachProviderSaveBaseline, registerProviderEditing } from "./provider-editing-scope";
import { reportOccurrenceScope, reportTableScopePrefix } from "../source/report-identity";

type Current<T> = T | (() => T);
export interface ProviderEditingOptions extends Pick<ReportEditingOptions, "canEdit" | "readOnlyReason" | "history" | "fields" | "validate" | "validation" | "validateBatch" | "requireSource"> {
  reportId?: Current<string>;
  params?: Current<Record<string, string>>;
  /** Getters are useful when query metadata is held by the host. Otherwise stable cell sources are used. */
  expectedRevision?: Current<string | undefined>;
  sourceToken?: Current<string | undefined>;
  onDiagnostic?(diagnostic: ReportDiagnostic): void;
}

function current<T>(value: Current<T>): T { return typeof value === "function" ? (value as () => T)() : value; }
function commonSource(edits: readonly ReportCellEdit[], field: "revision" | "sourceToken"): string | undefined {
  const values = new Set(edits.flatMap((edit) => edit.source?.[field] === undefined ? [] : [String(edit.source[field])]));
  return values.size === 1 ? [...values][0] : undefined;
}
function metadata(value: Current<string | undefined> | undefined, edits: readonly ReportCellEdit[], field: "revision" | "sourceToken", latest?: string, source?: Readonly<ReportQuerySource>, automatic = false): string | undefined {
  if (typeof value === "function") return value();
  if (automatic) return latest ?? source?.[field] ?? commonSource(edits, field) ?? value;
  return commonSource(edits, field) ?? latest ?? value ?? source?.[field];
}
function queryParams(query: ReportEditOperation["query"], reportId: string): Readonly<Record<string, string>> {
  if (!query) return {};
  const index = query.reportIds.indexOf(reportId);
  if (!query.reportParams || index < 0) return query.params;
  if (index !== query.reportIds.lastIndexOf(reportId)) throw new MachReportError("config", "重复报表的业务保存需要指定参数或由统一保存回调确定来源");
  return query.reportParams[index] ?? query.params;
}
function assertComposedRoute(query: ReportEditOperation["query"], reportId: string, edits: readonly ReportCellEdit[]): void {
  if (!query?.reportParams || query.reportIds.length < 2 || !edits.length) return;
  function belongs(edit: ReportCellEdit, index: number): boolean {
    return edit.table ? edit.table.id.startsWith(reportTableScopePrefix(index, reportId))
      : edit.source?.sourceScope === reportOccurrenceScope(index, reportId);
  }
  const index = query.reportIds.findIndex((id, position) => id === reportId && belongs(edits[0]!, position));
  if (index < 0 || edits.some(edit => !belongs(edit, index))) throw new ReportCellEditError("atomic");
}
function queryBinding(options: ProviderEditingOptions, operation: ReportEditOperation, edits: readonly ReportCellEdit[]) {
  const query = operation.query;
  const automatic = options.reportId === undefined;
  if (automatic && (!query || query.reportIds.length !== 1)) throw new MachReportError("config", "自动业务保存需要当前成功查询的单个报表上下文");
  const reportId = options.reportId === undefined ? query!.reportIds[0]! : current(options.reportId);
  if (!reportId.trim()) throw new MachReportError("config", "业务保存缺少报表 ID");
  if (automatic && new Set(edits.map(edit => edit.source?.sourceScope)).size > 1) throw new ReportCellEditError("atomic");
  assertComposedRoute(query, reportId, edits);
  const sources = query?.sources.filter(source => source.reportId === reportId) ?? [];
  const source = sources.length === 1 ? sources[0] : undefined;
  const params = { ...(options.params === undefined ? queryParams(query, reportId) : current(options.params)) };
  return { reportId, params, source, automatic,
    identity: JSON.stringify([reportId, params, query?.queryId, query?.sources]) };
}
function requestIdentity(operation: ReportEditOperation): string {
  return operation.requestId ?? globalThis.crypto?.randomUUID?.() ?? `mr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function copyDiagnostic(diagnostic: ReportDiagnostic): ReportDiagnostic {
  const { target, extension, componentPath } = diagnostic;
  return { ...diagnostic, ...(target ? { target: { ...target } } : {}),
    ...(extension && typeof extension === "object" ? { extension: { ...extension } } : {}),
    ...(Array.isArray(componentPath) ? { componentPath: [...componentPath] } : {}) };
}

/** Explicit persistence bridge. Direct callbacks own one logical editing session;
 * Preview instances isolate a shared bridge automatically. Registration never enables saving. */
export function createProviderEditing(provider: ReportProvider, options: ProviderEditingOptions = {}): ReportEditingOptions {
  if (!provider.save) throw new MachReportError("config", "ReportProvider.save 未配置，无法启用业务保存");
  let queryIdentity = "";
  let revision: string | undefined;
  let sourceToken: string | undefined;
  let generation = 0;
  function remember(result: Pick<ReportSaveResult, "revision" | "sourceToken">, identity: string, currentGeneration: number): void {
    if (identity !== queryIdentity || currentGeneration !== generation) return;
    revision = result.revision;
    if (result.sourceToken !== undefined) sourceToken = result.sourceToken;
  }
  async function saveBatch(batch: Readonly<ReportEditBatch>, operation: ReportEditOperation): Promise<ReportEditResult> {
    if (operation.signal.aborted) throw operation.signal.reason ?? new DOMException("Aborted", "AbortError");
    const { reportId, params, identity, source, automatic } = queryBinding(options, operation, batch.edits);
    const currentGeneration = ++generation;
    if (identity !== queryIdentity) { queryIdentity = identity; revision = undefined; sourceToken = undefined; }
    if (options.requireSource !== false && batch.edits.some((edit) => !edit.source)) throw new ReportCellEditError("missing");
    const edits = cloneReportSnapshot(batch.edits);
    const expectedRevision = metadata(options.expectedRevision, batch.edits, "revision", revision, source, automatic);
    const expectedToken = metadata(options.sourceToken, batch.edits, "sourceToken", sourceToken, source, automatic);
    const baseline = { reportId, params: { ...params }, revision: expectedRevision, sourceToken: expectedToken };
    const result = await provider.save!({ reportId, params, signal: operation.signal,
      requestId: batch.requestId, action: operation.action, edits,
      expectedRevision, sourceToken: expectedToken
    });
    if (operation.signal.aborted) throw operation.signal.reason ?? new DOMException("Aborted", "AbortError");
    assertProviderSaveResult(result, batch.edits.length);
    const conflicts = result.conflicts?.map((conflict) => ({ source: batch.edits[conflict.editIndex]?.source, address: batch.edits[conflict.editIndex]?.address, message: conflict.message,
      ...(conflict.currentValue === undefined ? {} : { currentValue: conflict.currentValue }),
      revision: conflict.revision ?? result.revision }));
    const receipt = { revision: result.revision, sourceToken: result.sourceToken, conflicts };
    const errors = result.diagnostics?.filter((diagnostic) => diagnostic.severity === "error").map(copyDiagnostic);
    if (!errors?.length && !conflicts?.length) remember(receipt, identity, currentGeneration);
    if (options.onDiagnostic) result.diagnostics?.map(copyDiagnostic).forEach((diagnostic) => observeOutput(() => options.onDiagnostic?.(diagnostic)));
    if (errors?.length) throw new MachReportError("edit", errors.map((diagnostic) => diagnostic.message).join("；"), { diagnostics: errors });
    return attachProviderSaveBaseline(receipt, baseline);
  }
  const editing: ReportEditingOptions = {
    requireSource: options.requireSource ?? true,
    canEdit: options.canEdit, readOnlyReason: options.readOnlyReason, history: options.history,
    fields: options.fields, validate: options.validate, validation: options.validation, validateBatch: options.validateBatch,
    saveBatch,
    save: (edit, operation) => saveBatch({ requestId: requestIdentity(operation), edits: [cloneReportSnapshot(edit)] }, operation)
  };
  registerProviderEditing(editing, () => createProviderEditing(provider, options));
  return editing;
}
