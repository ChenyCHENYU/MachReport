import { computed, shallowRef, toRaw, triggerRef, watch, type Ref } from "vue";
import {
  applyReportCellEditBatch, applyReportEditResult, createReportCellEditBatch,
  createReportCellResolver, ReportCellEditError,
  parseReportCellFieldInput, reportCellEditKey, assertReportValidation,
  type ReportValidationIssue,
  type RenderPlan, type ReportCellAddress, type ReportCellContext, type ReportCellEdit, type ReportCellInput, type ReportEditBatch, type ReportPreparedEdit,
  type ReportEditConflict, type ReportEditResult
} from "@agile-team/mach-report";
import type { ReportEditOperation, ReportEditingOptions, ReportEditQueryContext } from "../editing";
import { cloneReportSnapshot } from "../snapshot";
import { resolveCellField } from "../cell-field";
import { assertRecalculationReady, createEditAddressResolver, prepareCurrentTransaction, prepareHistoryTransaction, type EditTransaction, type HistoryEditTarget, type EditAddressResolver } from "./edit-recalculation";
import { createBoundedEditHistory, editHistoryLimits, mergeEditDifferences } from "./edit-history-state";
import { createProviderEditingScope } from "../provider-editing-scope";
import { captureSavedPreviewEvidence, captureSavedPreviewReceipt, type SavedPreviewEvidence } from "./saved-preview-freshness";

export interface EditHistoryHost {
  plan: Ref<RenderPlan | null>;
  options: Readonly<Ref<boolean | ReportEditingOptions>>;
  query?(): Readonly<ReportEditQueryContext> | null;
  blocked(): boolean;
  onChange(edit: ReportCellEdit): void;
  onError(message: string, cause: unknown): void;
  onSavedPreviewUnavailable?(plan: RenderPlan, evidence: SavedPreviewEvidence, cause?: unknown): void;
  errorMessage?(cause: unknown): string;
  addressResolver?(plan: RenderPlan): EditAddressResolver;
}
export class ReportEditConflictError extends Error {
  constructor(public readonly conflicts: readonly ReportEditConflict[]) { super(conflicts.map((item) => item.message).join("；")); this.name = "ReportEditConflictError"; }
}
interface EditLease { current(): boolean; sameSnapshot(): boolean }
type EditAction = NonNullable<ReportEditOperation["action"]>;
type EditOperation = ReportEditOperation & { action: EditAction };

function newRequestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `mr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function buildTransaction(plan: RenderPlan, target: readonly ReportCellInput[] | HistoryEditTarget, requestId: string, signal: AbortSignal): EditTransaction | Promise<EditTransaction> {
  if (Array.isArray(target)) return { batch: createReportCellEditBatch(plan, target, requestId) };
  return prepareHistoryTransaction(plan, target as HistoryEditTarget, requestId, signal).then((prepared) => Array.isArray(prepared) ? { batch: createReportCellEditBatch(plan, prepared, requestId) } : prepared);
}

/** Shared transaction path for single edits, paste, undo, redo and restore. */
export function useEditHistory(host: EditHistoryHost) {
  const providerEditing = createProviderEditingScope();
  const changes = shallowRef<ReportCellEdit[]>([]);
  const historyState = shallowRef(createBoundedEditHistory());
  const retained = historyState.value;
  let historyLimits = editHistoryLimits();
  const net = new Map<string, ReportCellEdit>();
  const local = new Map<string, ReportCellEdit>();
  const netDifferences = shallowRef<ReportCellEdit[]>([]);
  const conflicts = shallowRef<readonly ReportEditConflict[]>([]);
  const saving = shallowRef(false);
  const validationIssues = shallowRef<readonly ReportValidationIssue[]>([]);
  const lastError = shallowRef<string | null>(null);
  const localDifferences = shallowRef<ReportCellEdit[]>([]);
  const pendingEdits = shallowRef<readonly ReportCellEdit[]>([]);
  const pendingRevision = shallowRef(0);
  const hasPendingEdits = computed(() => pendingEdits.value.length > 0);
  const hasLocalDrafts = computed(() => localDifferences.value.length > 0);
  const differences = computed(() => {
    const items = netDifferences.value, plan = host.plan.value;
    if (!plan || !items.length) return items;
    const resolve = (host.addressResolver ?? createEditAddressResolver)(plan);
    return items.map((edit) => { const address = resolve(edit); return address ? { ...edit, address } : edit; });
  });
  const historyLimited = computed(() => historyState.value.limited);
  const canUndo = computed(() => !!host.options.value && !saving.value && !host.blocked() && !!historyState.value.undo);
  const canRedo = computed(() => !!host.options.value && !saving.value && !host.blocked() && !!historyState.value.redo);
  let controller: AbortController | null = null;
  let pending: Promise<boolean> | null = null;
  let generation = 0;
  let retry: { plan: RenderPlan; signature: string; requestId: string } | null = null;

  function cancel(): void { controller?.abort(); controller = null; saving.value = false; pending = null; }
  function reset(): void { generation++; pendingRevision.value++; cancel(); retry = null; changes.value = []; retained.clear(); triggerRef(historyState); net.clear(); local.clear(); netDifferences.value = []; conflicts.value = []; pendingEdits.value = []; validationIssues.value = []; localDifferences.value = []; lastError.value = null; }
  function getPendingEdits(): ReportCellEdit[] {
    const intentions = new Map<string, ReportCellEdit>();
    mergeEditDifferences(intentions, localDifferences.value);
    mergeEditDifferences(intentions, pendingEdits.value);
    return cloneReportSnapshot([...intentions.values()]);
  }
  function retainPending(edits: readonly ReportCellEdit[], issues: readonly ReportEditConflict[] = []): void {
    if (edits.length > 10_000) throw new ReportCellEditError("limit");
    pendingEdits.value = cloneReportSnapshot(edits);
    pendingRevision.value++;
    conflicts.value = cloneReportSnapshot(issues);
  }
  function options(): ReportEditingOptions | null {
    const option = host.options.value;
    return option ? typeof option === "object" ? option : {} : null;
  }
  function allowed(plan: RenderPlan, batch: ReportEditBatch, option: ReportEditingOptions, contexts?: readonly ReportCellContext[]): void {
    if (!host.options.value || host.blocked()) throw new ReportCellEditError("readonly");
    if (new Set([...pendingEdits.value, ...batch.edits].map(reportCellEditKey)).size > 10_000) throw new ReportCellEditError("limit");
    assertRecalculationReady(plan, batch.edits.every((edit) => !!edit.source));
    const resolve = createReportCellResolver(plan), retained = new Map(contexts?.map((context) => [reportCellEditKey(context), context]));
    for (const edit of batch.edits) {
      const context = contexts ? retained.get(reportCellEditKey(edit)) : resolve(edit.address);
      if (!context?.editable || option.canEdit?.(context) === false) throw new ReportCellEditError("readonly");
      if (option.requireSource && !context.source) throw new ReportCellEditError("missing");
      const field = resolveCellField(context, option);
      if (field) parseReportCellFieldInput(context, edit.value, field);
    }
  }
  async function persist(batch: ReportEditBatch, option: ReportEditingOptions, operation: ReportEditOperation): Promise<void | ReportEditResult> {
    const persistence = providerEditing(option);
    if (persistence.saveBatch) return persistence.saveBatch(cloneReportSnapshot(batch), operation);
    if (persistence.save && batch.edits.length > 1) throw new ReportCellEditError("atomic");
    if (batch.edits[0]) return persistence.save?.(cloneReportSnapshot(batch.edits[0]), operation);
  }
  async function validate(batch: ReportEditBatch, option: ReportEditingOptions, operation: ReportEditOperation): Promise<void> {
    for (const edit of batch.edits) {
      const message = await option.validate?.(cloneReportSnapshot(edit), operation);
      if (message) throw new Error(message);
      if (operation.signal.aborted) return;
    }
  }
  function publish(plan: RenderPlan, batch: ReportEditBatch, action: EditAction, persisted: boolean, limits: ReturnType<typeof editHistoryLimits>): boolean {
    const currentGeneration = generation;
    host.plan.value = plan;
    const published = host.plan.value;
    if (generation !== currentGeneration || toRaw(published) !== toRaw(plan)) return false;
    changes.value.push(...batch.edits); triggerRef(changes);
    mergeEditDifferences(net, batch.edits);
    netDifferences.value = [...net.values()];
    if (persisted) {
      for (const edit of batch.edits) local.delete(reportCellEditKey(edit));
    } else mergeEditDifferences(local, batch.edits);
    localDifferences.value = [...local.values()];
    if (action === "edit") { retained.append(batch.edits, limits); triggerRef(historyState); }
    clearPending(batch.edits);
    retry = null;
    for (const edit of batch.edits) {
      if (generation !== currentGeneration || host.plan.value !== published) break;
      try { host.onChange(cloneReportSnapshot(edit)); } catch { /* Observers do not own an already published edit. */ }
    }
    return generation === currentGeneration && host.plan.value === published;
  }
  function retainRequestId(plan: RenderPlan, batch: ReportEditBatch, action: NonNullable<ReportEditOperation["action"]>): void {
    const signature = JSON.stringify([action, batch.edits]);
    if (retry?.plan === plan && retry.signature === signature) batch.requestId = retry.requestId;
    else retry = { plan, signature, requestId: batch.requestId };
  }
  function reportFailure(cause: unknown): void {
    lastError.value = host.errorMessage?.(cause) ?? (cause instanceof Error ? cause.message : "Cell edit failed");
    host.onError(lastError.value, cause);
  }
  function clearPending(edits: readonly ReportCellEdit[]): void {
    const saved = new Set(edits.map(reportCellEditKey));
    pendingEdits.value = pendingEdits.value.filter(edit => !saved.has(reportCellEditKey(edit)));
    pendingRevision.value++;
    if (!pendingEdits.value.length) conflicts.value = [];
  }
  function rememberPending(batch: ReportEditBatch, issues: readonly ReportEditConflict[]): void {
    const intentions = new Map(pendingEdits.value.map(edit => [reportCellEditKey(edit), edit]));
    mergeEditDifferences(intentions, batch.edits);
    retainPending([...intentions.values()], issues);
  }
  function assertSaveResult(batch: ReportEditBatch, result: void | ReportEditResult): void {
    if (!result?.conflicts?.length) return;
    rememberPending(batch, result.conflicts);
    throw new ReportEditConflictError(result.conflicts);
  }
  function retainFailure(cause: unknown, batch: ReportEditBatch | null): unknown {
    if (!batch || !(cause instanceof ReportCellEditError) || cause.code !== "conflict") return cause;
    const issues = batch.edits.map(edit => ({ source: edit.source, address: edit.address, message: host.errorMessage?.(cause) ?? cause.message }));
    rememberPending(batch, issues);
    return new ReportEditConflictError(issues);
  }
  function requireSavedRefresh(plan: RenderPlan, batch: ReportEditBatch, receipt: ReturnType<typeof captureSavedPreviewReceipt>, cause?: unknown): false {
    retry = null;
    clearPending(batch.edits);
    try { host.onSavedPreviewUnavailable?.(plan, captureSavedPreviewEvidence(batch.edits, receipt), cause); } catch { /* The receipt remains acknowledged if a UI observer fails. */ }
    return false;
  }
  function commitProjection(plan: RenderPlan, batch: ReportEditBatch, result: void | ReportEditResult, prepared?: ReportPreparedEdit): RenderPlan {
    if (prepared) return prepared.commit(result);
    return applyReportEditResult(applyReportCellEditBatch(plan, batch), batch, result);
  }
  watch(() => {
    const option = options();
    return [option?.history?.maxSteps, option?.history?.maxBytes] as const;
  }, ([maxSteps, maxBytes]) => {
    try {
      historyLimits = editHistoryLimits({ maxSteps, maxBytes });
      retained.resize(historyLimits); triggerRef(historyState);
    } catch (cause) { reportFailure(cause); }
  }, { flush: "sync" });
  async function validateCandidate(transaction: EditTransaction, plan: RenderPlan, option: ReportEditingOptions, operation: ReportEditOperation): Promise<void> {
    if (option.validation) {
      if (!transaction.prepared) throw new Error("整批规则校验需要来源数据会话；请使用 createReportSource 或 createReportEditSession");
      validationIssues.value = [...transaction.prepared.validate(option.validation)];
    }
    if (option.validateBatch) {
      const candidate = transaction.prepared?.plan ?? applyReportCellEditBatch(plan, transaction.batch);
      const issues = await option.validateBatch(cloneReportSnapshot(transaction.batch), cloneReportSnapshot(candidate), operation);
      if (issues && !operation.signal.aborted) validationIssues.value = [...validationIssues.value, ...cloneReportSnapshot(issues)];
    }
    if (!operation.signal.aborted) assertReportValidation(validationIssues.value, option.validation?.warningPolicy);
  }
  async function saveTransaction(plan: RenderPlan, transaction: EditTransaction, option: ReportEditingOptions, operation: EditOperation, lease: EditLease): Promise<boolean> {
    const { batch, contexts } = transaction;
    await validate(batch, option, operation);
    if (!lease.current()) return false;
    allowed(plan, batch, option, contexts);
    const preparing = transaction.prepared ? undefined : prepareCurrentTransaction(plan, batch, operation.signal);
    if (preparing) transaction.prepared = await preparing;
    if (!lease.current()) return false;
    allowed(plan, batch, option, contexts);
    await validateCandidate(transaction, plan, option, operation);
    return lease.current() && publishAfterSave(plan, transaction, option, operation, lease);
  }
  async function publishAfterSave(plan: RenderPlan, transaction: EditTransaction, option: ReportEditingOptions, operation: EditOperation, lease: EditLease): Promise<boolean> {
    const { batch, contexts, prepared } = transaction;
    const result = await persist(batch, option, operation);
    if (!lease.current()) return false;
    const written = !!(option.save || option.saveBatch) && !result?.conflicts?.length;
    const receipt = written ? captureSavedPreviewReceipt(result) : undefined;
    const recover = (cause?: unknown) => receipt && lease.sameSnapshot() ? requireSavedRefresh(plan, batch, receipt, cause) : false;
    try {
      assertSaveResult(batch, result);
      allowed(plan, batch, option, contexts);
      const next = prepared?.commitAsync ? await prepared.commitAsync(result) : commitProjection(plan, batch, result, prepared);
      if (!lease.current()) return recover();
      if (prepared?.commitAsync) allowed(plan, batch, option, contexts);
      return publish(next, batch, operation.action, written, historyLimits);
    } catch (cause) {
      if (receipt && lease.sameSnapshot()) return recover(cause);
      throw cause;
    }
  }
  async function execute(inputs: readonly ReportCellInput[] | HistoryEditTarget, action: EditAction): Promise<boolean> {
    const plan = host.plan.value;
    const option = options();
    if (!plan || !option || host.blocked()) return false;
    const current = new AbortController();
    const currentGeneration = generation;
    controller = current;
    saving.value = true;
    lastError.value = null;
    validationIssues.value = [];
    const sameSnapshot = () => currentGeneration === generation && host.plan.value === plan;
    const isCurrent = () => sameSnapshot() && controller === current && !current.signal.aborted && host.options.value !== false;
    const lease = { current: isCurrent, sameSnapshot };
    let attempted: ReportEditBatch | null = null;
    try {
      historyLimits = editHistoryLimits(option.history);
      const building = buildTransaction(plan, inputs, newRequestId(), current.signal);
      const transaction = building instanceof Promise ? await building : building;
      if (!isCurrent()) return false;
      const { batch, contexts } = transaction;
      attempted = batch;
      allowed(plan, batch, option, contexts);
      const requested = batch.edits;
      batch.edits = batch.edits.filter((edit) => !Object.is(edit.previousValue, edit.value));
      if (!batch.edits.length) { clearPending(requested); return true; }
      retainRequestId(plan, batch, action);
      allowed(plan, batch, option, contexts);
      const query = host.query?.();
      const operation: EditOperation = { signal: current.signal, requestId: batch.requestId, action,
        ...(query ? { query: cloneReportSnapshot(query) } : {}) };
      return await saveTransaction(plan, transaction, option, operation, lease) && currentGeneration === generation;
    } catch (cause) {
      if (!isCurrent()) return false;
      reportFailure(retainFailure(cause, attempted));
      return false;
    } finally { if (controller === current) { controller = null; saving.value = false; } }
  }
  async function apply(inputs: readonly ReportCellInput[] | HistoryEditTarget, action: NonNullable<ReportEditOperation["action"]> = "edit"): Promise<boolean> {
    if (pending) return pending;
    const task = execute(inputs, action);
    pending = task;
    const success = await task;
    if (pending === task) pending = null;
    return success;
  }
  async function undo(): Promise<boolean> {
    const currentGeneration = generation;
    const last = retained.undo;
    if (!last || saving.value) return false;
    if (!await apply({ edits: last, value: "previousValue" }, "undo")) return false;
    if (currentGeneration !== generation) return false;
    retained.completeUndo(); triggerRef(historyState);
    return true;
  }
  async function redo(): Promise<boolean> {
    const currentGeneration = generation;
    const last = retained.redo;
    if (!last || saving.value) return false;
    if (!await apply({ edits: last, value: "value" }, "redo")) return false;
    if (currentGeneration !== generation) return false;
    retained.completeRedo(); triggerRef(historyState);
    return true;
  }
  async function restore(): Promise<boolean> {
    const currentGeneration = generation;
    if (!differences.value.length || saving.value) return false;
    if (!await apply({ edits: differences.value, value: "previousValue" }, "restore")) return false;
    if (currentGeneration !== generation) return false;
    retained.clear(); triggerRef(historyState);
    return true;
  }
  function settle(): boolean | Promise<boolean> {
    if (!pending) return !saving.value && !hasPendingEdits.value;
    const currentGeneration = generation;
    return pending.then((success) => success && currentGeneration === generation && !saving.value && !hasPendingEdits.value);
  }
  function resolveAddress(edit: ReportCellEdit): ReportCellAddress | null {
    return host.plan.value ? (host.addressResolver ?? createEditAddressResolver)(host.plan.value)(edit) : null;
  }
  return { settle, resolveAddress, validationIssues, changes, differences, localDifferences, hasLocalDrafts, pendingEdits, pendingRevision, hasPendingEdits, getPendingEdits, retainPending, lastError, conflicts, saving, canUndo, canRedo, historyLimited, apply, undo, redo, restore, cancel, reset };
}
