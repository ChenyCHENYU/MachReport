import { getReportEditSession, reportCellEditKey, ReportCellEditError, type RenderPlan, type ReportCellAddress, type ReportCellContext, type ReportCellEdit, type ReportCellInput, type ReportCellSource, type ReportEditBatch, type ReportPreparedEdit } from "@agile-team/mach-report";
import { createReportCellIndex } from "../../editing/context";
import { sourceRowKey } from "../../editing/session-data";

export interface HistoryEditTarget { edits: readonly ReportCellEdit[]; value: "previousValue" | "value" }
export interface EditTransaction { batch: ReportEditBatch; contexts?: readonly ReportCellContext[]; prepared?: ReportPreparedEdit }
/** Serialized Worker/raw plans retain the marker but cannot retain a source-backed session. */
export function assertRecalculationReady(plan: RenderPlan, sourceAvailable: boolean): void {
  if (plan.requiresRecalculation && (!sourceAvailable || !getReportEditSession(plan))) throw new ReportCellEditError("recalculation");
}
export async function prepareHistoryTransaction(plan: RenderPlan, target: HistoryEditTarget, requestId: string, signal: AbortSignal): Promise<EditTransaction | ReportCellInput[]> {
  const stable = target.edits.every((edit) => !!edit.source);
  assertRecalculationReady(plan, stable);
  const session = getReportEditSession(plan);
  if (session && stable) return session.prepareHistory(plan, target.edits, target.value, requestId, { signal });
  const resolve = createEditAddressResolver(plan);
  return target.edits.map((edit) => { const address = resolve(edit); if (!address) throw new ReportCellEditError("missing"); return { address, value: edit[target.value] }; });
}
export function prepareCurrentTransaction(plan: RenderPlan, batch: ReportEditBatch, signal: AbortSignal): Promise<ReportPreparedEdit> | undefined {
  const stable = batch.edits.every((edit) => !!edit.source);
  assertRecalculationReady(plan, stable);
  return stable ? getReportEditSession(plan)?.prepare(plan, batch, { signal }) : undefined;
}
export type EditCellIdentity = Pick<ReportCellEdit, "address" | "source" | "table">;
export interface EditAddressResolver {
  (edit: EditCellIdentity): ReportCellAddress | null;
  all(edit: EditCellIdentity): ReportCellAddress[];
}
interface SourceGrid { pageIndex: number; componentIndex: number; rowCount: number; columnKeys: readonly string[] }

function indexSourceGrids(plan: RenderPlan, cells: ReturnType<typeof createReportCellIndex>) {
  const rows = new Map<string, SourceGrid[]>();
  const explicit = new Map<string, ReportCellContext[]>();
  plan.pages.forEach((page, pageIndex) => page.components.forEach((component, componentIndex) => {
    const grid = component.grid;
    if (!grid) return;
    // Explicit sources can override inherited fields and may sit at merged anchors.
    if (grid.cells.some(row => row.some(cell => cell?.source !== undefined))) {
      for (const context of cells.entries(pageIndex, componentIndex)) {
        if (context.source) appendLocation(explicit, reportCellEditKey(context), context);
      }
      return;
    }
    const table = component.table, source = table?.source, rowKey = source?.rowKey;
    if (source && rowKey !== undefined) {
      appendLocation(rows, sourceRowKey({ ...source, rowKey }), { pageIndex, componentIndex, rowCount: grid.cells.length, columnKeys: table.columnKeys });
    }
  }));
  return { rows, explicit };
}

function appendLocation<T>(index: Map<string, T[]>, key: string, location: T): void {
  const locations = index.get(key);
  if (locations) locations.push(location);
  else index.set(key, [location]);
}

function inheritedContexts(source: Readonly<ReportCellSource>, locations: readonly SourceGrid[], resolve: (address: ReportCellAddress) => ReportCellContext | null): ReportCellContext[] {
  const found: ReportCellContext[] = [];
  for (const { pageIndex, componentIndex, rowCount, columnKeys } of locations) {
    const columns: number[] = [];
    for (let columnIndex = 0; columnIndex < columnKeys.length; columnIndex++) {
      if (columnKeys[columnIndex] === source.field) columns.push(columnIndex);
    }
    if (!columns.length) continue;
    for (let rowIndex = 0; rowIndex < rowCount; rowIndex++) {
      for (const columnIndex of columns) {
        const context = resolve({ pageIndex, componentIndex, rowIndex, columnIndex });
        if (context?.source) found.push(context);
      }
    }
  }
  return found;
}

function inPlanOrder(left: ReportCellContext, right: ReportCellContext): number {
  const a = left.address, b = right.address;
  return a.pageIndex - b.pageIndex || a.componentIndex - b.componentIndex || a.rowIndex - b.rowIndex || a.columnIndex - b.columnIndex;
}
/** One source index per publication/paint; every mirror is marked, while navigation prefers its original table. */
export function createEditAddressResolver(plan: RenderPlan, cells = createReportCellIndex(plan)): EditAddressResolver {
  const resolve = cells.resolve;
  let index: ReturnType<typeof indexSourceGrids> | undefined;
  function contexts(edit: EditCellIdentity): readonly ReportCellContext[] {
    if (edit.source) {
      index ??= indexSourceGrids(plan, cells);
      const direct = index.explicit.get(reportCellEditKey(edit));
      const rows = index.rows.get(sourceRowKey(edit.source));
      if (!rows) return direct ?? [];
      const inherited = inheritedContexts(edit.source, rows, resolve);
      return direct ? [...direct, ...inherited].sort(inPlanOrder) : inherited;
    }
    const context = resolve(edit.address);
    if (!context) return [];
    return !edit.table || reportCellEditKey(context) === reportCellEditKey(edit) ? [context] : [];
  }
  const locate: EditAddressResolver = (edit) => {
    const locations = contexts(edit), context = locations.find((item) => item.table?.id === edit.table?.id) ?? locations[0];
    return context ? { ...context.address } : null;
  };
  locate.all = (edit) => contexts(edit).map((context) => ({ ...context.address }));
  return locate;
}
