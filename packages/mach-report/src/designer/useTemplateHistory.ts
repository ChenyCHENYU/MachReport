import { computed, ref, shallowRef } from "vue";
import { applyHistoryFrame, createHistoryFrame, historyFrameBytes, type HistoryFrame } from "./history-patch";
import type { TemplateHistoryAction } from "./history-actions";

/** Session-only coordinates are bounded and never serialized into a report document. */
export interface TemplateHistoryContext {
  pageIndex: number;
  componentIndex?: number;
  componentIndices?: number[];
  listIndex?: number;
  fieldIndex?: number;
  section?: "fields" | "component" | "template" | "tools" | "advanced";
}
type ContextFrame = HistoryFrame & { action?: TemplateHistoryAction; view?: { before: TemplateHistoryContext; after: TemplateHistoryContext } };
const copyContext = (context: TemplateHistoryContext): TemplateHistoryContext => ({ ...context, ...(context.componentIndices ? { componentIndices: context.componentIndices.slice() } : {}) });
const frameBytes = (frame: ContextFrame) => historyFrameBytes(frame) + (frame.action?.length ?? 0) * 2 + (frame.view ? 128 + ((frame.view.before.componentIndices?.length ?? 0) + (frame.view.after.componentIndices?.length ?? 0)) * 8 : 0);
const withContext = (frame: HistoryFrame, context?: TemplateHistoryContext, action?: TemplateHistoryAction): ContextFrame => ({ ...frame, ...(action ? { action } : {}), ...(context ? { view: { before: copyContext(context), after: copyContext(context) } } : {}) });

/** Pruning changes array length; checkpoint cadence follows the retained delta chain. */
function needsCheckpoint(frames: readonly HistoryFrame[]): boolean {
  const first = Math.max(0, frames.length - 19);
  for (let index = frames.length - 1; index >= first; index--) if (frames[index]!.kind === "snapshot") return false;
  return true;
}

/** Private reversible deltas retain invalid input too; checkpoints bound reconstruction work. */
export function useTemplateHistory(initial: string, budget = { entries: 100, bytes: 16 * 1024 * 1024 }) {
  if (![budget.entries, budget.bytes].every((item) => Number.isSafeInteger(item) && item > 0)) throw new RangeError("History budgets must be positive safe integers");
  const frames = shallowRef<ContextFrame[]>([{ kind: "snapshot", value: initial }]);
  const cursor = ref(0);
  const value = ref(initial);
  const canUndo = computed(() => cursor.value > 0);
  const canRedo = computed(() => cursor.value + 1 < frames.value.length);
  const undoAction = computed(() => canUndo.value ? frames.value[cursor.value]?.action : undefined);
  const redoAction = computed(() => canRedo.value ? frames.value[cursor.value + 1]?.action : undefined);
  const current = computed(() => value.value);
  const retainedBytes = computed(() => frames.value.reduce((sum, frame) => sum + frameBytes(frame), 0));
  const context = shallowRef<TemplateHistoryContext>();
  let group: string | undefined;
  let groupTime = 0;
  let groupBase: string | undefined;
  function endGroup(): void { group = undefined; groupBase = undefined; }
  function reset(snapshot: string, nextContext?: TemplateHistoryContext): void {
    endGroup();
    frames.value = [withContext({ kind: "snapshot", value: snapshot }, nextContext)]; cursor.value = 0; value.value = snapshot; context.value = nextContext;
  }
  function at(index: number): string {
    let checkpoint = index;
    while (checkpoint > 0 && frames.value[checkpoint]!.kind !== "snapshot") checkpoint--;
    let result = "";
    for (; checkpoint <= index; checkpoint++) result = applyHistoryFrame(result, frames.value[checkpoint]!);
    return result;
  }
  function prune(next: ContextFrame[]): ContextFrame[] {
    let bytes = next.reduce((sum, frame) => sum + frameBytes(frame), 0);
    while (next.length > 1 && (next.length > budget.entries || bytes > budget.bytes)) {
      const first = next[0] as Extract<HistoryFrame, { kind: "snapshot" }>;
      const second = next[1]!;
      const replacement = withContext({ kind: "snapshot", value: applyHistoryFrame(first.value, second) }, second.view?.after);
      bytes += frameBytes(replacement) - frameBytes(first) - frameBytes(second);
      next.splice(0, 2, replacement);
    }
    return next;
  }
  function annotate(nextContext?: TemplateHistoryContext): void {
    if (!nextContext) return;
    const next = frames.value.slice();
    const current = next[cursor.value]!;
    next[cursor.value] = current.view ? { ...current, view: { before: current.view.before, after: copyContext(nextContext) } } : withContext(current, nextContext);
    frames.value = next;
  }
  function record(snapshot: string, nextContext?: TemplateHistoryContext, mergeGroup?: string, action?: TemplateHistoryAction): boolean {
    if (value.value === snapshot) return false;
    const next = frames.value.slice(0, cursor.value + 1);
    const now = Date.now();
    const merge = !!mergeGroup && mergeGroup === group && now - groupTime <= 600 && cursor.value > 0 && !canRedo.value && next.at(-1)?.action === action;
    if (merge) {
      const previous = next.pop()!;
      const base = groupBase ?? at(cursor.value - 1);
      const frame = withContext(createHistoryFrame(base, snapshot, needsCheckpoint(next)), previous.view?.before ?? nextContext, action);
      if (frame.view && nextContext) frame.view.after = copyContext(nextContext);
      next.push(frame);
    } else {
      groupBase = mergeGroup ? value.value : undefined;
      next.push(withContext(createHistoryFrame(value.value, snapshot, needsCheckpoint(next)), nextContext, action));
    }
    group = mergeGroup;
    groupTime = now;
    frames.value = prune(next); cursor.value = frames.value.length - 1; value.value = snapshot;
    return true;
  }
  function move(delta: -1 | 1): string | undefined {
    endGroup();
    if (delta < 0 ? !canUndo.value : !canRedo.value) return;
    const frame = frames.value[cursor.value]!;
    context.value = delta < 0 ? frame.view?.before : frames.value[cursor.value + 1]?.view?.after;
    if (delta < 0 && frame.kind === "patch") value.value = applyHistoryFrame(value.value, frame, true);
    else if (delta > 0) value.value = applyHistoryFrame(value.value, frames.value[cursor.value + 1]!);
    else value.value = at(cursor.value - 1);
    cursor.value += delta;
    return value.value;
  }
  /** Finalize tool cleanup in the same transaction that applied its document change. */
  function amend(snapshot: string, nextContext?: TemplateHistoryContext): boolean {
    if (!cursor.value || canRedo.value || value.value === snapshot) return false;
    const next = frames.value.slice();
    const previous = next.pop()!;
    const frame = withContext(createHistoryFrame(at(cursor.value - 1), snapshot, needsCheckpoint(next)), previous.view?.before ?? nextContext, previous.action);
    if (frame.view && nextContext) frame.view.after = copyContext(nextContext);
    next.push(frame);
    frames.value = prune(next); cursor.value = frames.value.length - 1; value.value = snapshot;
    endGroup();
    return true;
  }
  return { canUndo, canRedo, undoAction, redoAction, current, context, retainedBytes, reset, record, amend, move, annotate, endGroup };
}
