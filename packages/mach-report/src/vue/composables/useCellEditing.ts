import { computed, onScopeDispose, shallowRef, watch, type Ref } from "vue";
import {
  createReportCellEditBatch, getReportCellContext, reportCellEditKey, ReportCellEditError, validateReportCellFieldDefinition,
  type RenderPlan, type ReportCellAddress, type ReportCellEdit, type ReportCellContext
} from "@agile-team/mach-report";
import type { ReportEditingOptions, ReportEditQueryContext } from "../editing";
import { cloneReportSnapshot } from "../snapshot";
import { useEditHistory } from "./useEditHistory";
import { mergeEditDifferences } from "./edit-history-state";
import { resolveCellField } from "../cell-field";
import { createCellEditor, type CellEditor } from "../cell-editor";
import { assertRecalculationReady, type EditAddressResolver } from "./edit-recalculation";
import type { SavedPreviewEvidence } from "./saved-preview-freshness";

interface EditorSession {
  plan: RenderPlan;
  address: ReportCellAddress;
  editor: CellEditor;
}
export type EditorNavigationKey = "Enter" | "Tab";
type NavigateAfterEdit = (plan: RenderPlan, ownsFocus: () => boolean) => Promise<void>;

interface CellEditingHost {
  plan: Ref<RenderPlan | null>;
  options: Readonly<Ref<boolean | ReportEditingOptions>>;
  query?(): Readonly<ReportEditQueryContext> | null;
  blocked(): boolean;
  label(): string;
  /** Opening a discard dialog must not blur-save input behind the dialog. */
  suspendBlur?(): boolean;
  errorMessage?(cause: unknown): string;
  onChange(edit: ReportCellEdit): void;
  onError(message: string, cause: unknown): void;
  onSavedPreviewUnavailable?(plan: RenderPlan, evidence: SavedPreviewEvidence, cause?: unknown): void;
  prepareNavigation?(address: ReportCellAddress, key: EditorNavigationKey, backwards: boolean): NavigateAfterEdit | undefined;
  onInspect?(address: ReportCellAddress): void;
  addressResolver?(plan: RenderPlan): EditAddressResolver;
  resolveCell?(plan: RenderPlan, address: ReportCellAddress): ReportCellContext | null;
}

export function reportCellAddress(cell: HTMLElement): ReportCellAddress | null {
  const holder = cell.closest<HTMLElement>(".mrp-page-holder");
  const component = cell.closest<HTMLElement>("[data-mr-component-index]");
  if (!holder || !component) return null;
  const address = {
    pageIndex: Number(holder.dataset.page) - 1,
    componentIndex: Number(component.dataset.mrComponentIndex),
    rowIndex: Number(cell.dataset.mrRowIndex),
    columnIndex: Number(cell.dataset.mrColumnIndex)
  };
  return Object.values(address).every((value) => Number.isInteger(value) && value >= 0) ? address : null;
}

function trackEditorFocus(input: HTMLElement) {
  const document = input.ownerDocument;
  let moved = document.activeElement !== input;
  function onFocus(event: FocusEvent): void {
    if (event.target !== input && event.target !== document.body) moved = true;
  }
  function onPointer(event: PointerEvent): void { if (event.target !== input) moved = true; }
  document.addEventListener("focusin", onFocus, true);
  document.addEventListener("pointerdown", onPointer, true);
  return {
    owns: () => !moved && (document.activeElement === input || document.activeElement === document.body),
    stop() {
      moved = true;
      document.removeEventListener("focusin", onFocus, true);
      document.removeEventListener("pointerdown", onPointer, true);
    }
  };
}

/** One delegated editor per preview; no watchers or inputs are allocated per cell. */
export function useCellEditing(host: CellEditingHost) {
  const active = shallowRef<EditorSession | null>(null);
  const history = useEditHistory({
    ...host,
    onSavedPreviewUnavailable(plan, evidence, cause) {
      if (active.value?.plan === plan) closeEditor();
      host.onSavedPreviewUnavailable?.(plan, evidence, cause);
    }
  });
  const { saving, changes } = history;
  const inputChanged = shallowRef(false);
  const pendingLocalChanges = computed(() => inputChanged.value || history.hasLocalDrafts.value || history.hasPendingEdits.value);
  let pending: Promise<boolean> | null = null;
  let stopTrackingFocus: (() => void) | undefined;

  function closeEditor(): void {
    const session = active.value;
    active.value = null;
    inputChanged.value = false;
    session?.editor.root.remove();
  }
  function cancel(): void {
    closeEditor();
    stopTrackingFocus?.();
    stopTrackingFocus = undefined;
    history.cancel();
    pending = null;
  }

  function reset(): void {
    cancel();
    history.reset();
  }

  /** Keep typed intent before moving focus into conflict review, without retrying a save. */
  function pauseForReview(): boolean {
    if (saving.value || host.blocked()) return false;
    const session = active.value;
    if (!session) return true;
    try {
      if (!isCurrent(session)) return false;
      const edits = createReportCellEditBatch(session.plan, [{ address: session.address, value: session.editor.value() }], "review").edits;
      const intentions = new Map(history.getPendingEdits().map(edit => [reportCellEditKey(edit), edit]));
      mergeEditDifferences(intentions, edits);
      history.retainPending([...intentions.values()], history.conflicts.value);
      cancel();
      return true;
    } catch (cause) { reportFailure(cause); return false; }
  }

  function isCurrent(session: EditorSession): boolean {
    return active.value === session && host.plan.value === session.plan;
  }

  async function save(session: EditorSession, ownsFocus?: () => boolean): Promise<boolean> {
    const success = await history.apply([{ address: session.address, value: session.editor.value() }]);
    if (success) {
      if (active.value === session) closeEditor();
      return true;
    }
    if (active.value === session) {
      session.editor.input.disabled = host.blocked() || saving.value;
      session.editor.feedback(history.lastError.value ?? undefined);
      if (ownsFocus?.() ?? true) session.editor.input.focus();
    }
    return false;
  }

  async function commit(ownsFocus?: () => boolean): Promise<boolean> {
    if (pending) return pending;
    const session = active.value;
    if (!session) return history.settle();
    if (!isCurrent(session)) { cancel(); return false; }
    inputChanged.value = session.editor.input.value !== session.editor.initialInput;
    session.editor.input.disabled = true;
    const task = save(session, ownsFocus);
    pending = task;
    const result = await task;
    if (pending === task) pending = null;
    return result;
  }

  function settle(): boolean | Promise<boolean> { return active.value || pending ? commit().then(success => success && history.settle()) : history.settle(); }

  async function commitAndNavigate(session: EditorSession, key: EditorNavigationKey, backwards: boolean): Promise<void> {
    stopTrackingFocus?.();
    const focus = trackEditorFocus(session.editor.input);
    stopTrackingFocus = focus.stop;
    const ownsFocus = () => !host.blocked() && focus.owns();
    try {
      const navigate = host.prepareNavigation?.(session.address, key, backwards);
      if (!await commit(ownsFocus)) return;
      const plan = host.plan.value;
      if (plan && ownsFocus()) await navigate?.(plan, ownsFocus);
    } catch (cause) {
      if (ownsFocus()) reportFailure(cause);
    } finally {
      focus.stop();
      if (stopTrackingFocus === focus.stop) stopTrackingFocus = undefined;
    }
  }

  function onEditorKey(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      const cell = active.value?.editor.root.parentElement;
      cancel();
      cell?.focus({ preventScroll: true });
      return;
    }
    if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
      event.preventDefault();
      const session = active.value;
      if (session && !pending) void commitAndNavigate(session, event.key, event.shiftKey);
    }
  }

  function reportFailure(cause: unknown): void { host.onError(host.errorMessage?.(cause) ?? (cause instanceof Error ? cause.message : "无法编辑单元格"), cause); }

  async function editCell(cell: HTMLElement): Promise<void> {
    if (!host.options.value || host.blocked()) return;
    if (!await commit() || !cell.isConnected) return;
    const plan = host.plan.value;
    const address = reportCellAddress(cell);
    if (!plan || !address || !host.options.value || host.blocked()) return;
    host.onInspect?.(address);
    const options = typeof host.options.value === "object" ? host.options.value : {};
    try {
      const context = host.resolveCell ? host.resolveCell(plan, address) : getReportCellContext(plan, address);
      if (!context?.editable || options.canEdit?.(context) === false) return;
      assertRecalculationReady(plan, !!context.source);
      if (options.requireSource && !context.source) throw new ReportCellEditError("missing");
      const field = resolveCellField(context, options);
      if (field) validateReportCellFieldDefinition(context, field);
      const editor = createCellEditor(cell, host.label(), context, field);
      const input = editor.input;
      active.value = { plan, address, editor };
      inputChanged.value = false;
      input.addEventListener("keydown", (event) => onEditorKey(event as KeyboardEvent));
      input.addEventListener("input", () => { inputChanged.value = input.value !== editor.initialInput; editor.feedback(); });
      input.addEventListener("change", () => { inputChanged.value = input.value !== editor.initialInput; });
      input.addEventListener("blur", () => { if (!saving.value && !host.blocked() && !host.suspendBlur?.()) void commit(); });
      editor.focus();
    } catch (cause) {
      reportFailure(cause);
    }
  }

  async function onDoubleClick(event: MouseEvent): Promise<void> {
    const target = event.target;
    if (!(target instanceof Element) || target.closest(".mrp-cell-editor")) return;
    const cell = target.closest<HTMLElement>("td[data-mr-row-index]");
    if (cell) await editCell(cell);
  }

  // A host refresh keeps the draft mounted. Freeze its native input as well as transactions,
  // so a previously approved replacement cannot discard text typed after that approval.
  watch([active, saving, () => active.value && host.blocked()], () => {
    if (active.value) active.value.editor.input.disabled = host.blocked() || saving.value;
  }, { flush: "sync" });
  watch(host.options, (option, previous) => { if (!option || option !== previous) cancel(); }, { flush: "sync" });
  watch(host.plan, () => {
    if (active.value && host.plan.value !== active.value.plan) closeEditor();
  }, { flush: "sync" });
  onScopeDispose(reset);
  return {
    ...history, active, saving, changes, pendingLocalChanges, cancel, reset, commit, settle, pauseForReview, onDoubleClick, editCell,
    getChanges: (): ReportCellEdit[] => cloneReportSnapshot(changes.value)
  };
}
