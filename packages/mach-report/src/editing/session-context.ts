import type { PlanComponent, RenderPlan, ReportCellSource } from "../schema/render-plan";
import { createReportCellIndex, createReportCellResolver, type ReportCellContext } from "./context";
import { reportCellEditKey, type ReportCellInput } from "./batch";
import type { ReportCellEdit } from "./apply";
import { ReportCellEditError } from "./value";
import { sourceRowKey } from "./session-data";

type RequestedFields = Map<string, Set<string>>;

function targeted(fields: RequestedFields, source: Readonly<ReportCellSource> | undefined): boolean {
  return !!source && fields.get(sourceRowKey(source))?.has(source.field) === true;
}

function relevantColumns(component: PlanComponent, fields: RequestedFields): number[] | undefined {
  // Explicit cell identities may point outside the component's table source. Resolve physical
  // anchors through the shared geometry engine for those grids, including merged columns.
  if (component.grid!.cells.some(row => Array.isArray(row) && row.some(cell => targeted(fields, cell?.source)))) return undefined;
  const table = component.table!, source = table.source;
  if (source?.rowKey === undefined) return [];
  const requested = fields.get(sourceRowKey({ ...source, rowKey: source.rowKey }));
  return requested ? table.columnKeys.flatMap((field, index) => requested.has(field) ? [index] : []) : [];
}

/** Resolve only the requested identities, allowing later visible mirrors to win as before. */
export function indexSessionContexts(plan: RenderPlan, edits: readonly ReportCellEdit[]): Map<string, ReportCellContext> {
  const fields: RequestedFields = new Map(), result = new Map<string, ReportCellContext>();
  for (const { source } of edits) {
    if (!source) continue;
    const key = sourceRowKey(source), requested = fields.get(key) ?? new Set<string>();
    requested.add(source.field); fields.set(key, requested);
  }
  if (!fields.size) return result;
  const cells = createReportCellIndex(plan);
  function keep(context: ReportCellContext | null): void {
    if (context?.editable && targeted(fields, context.source)) result.set(reportCellEditKey(context), context);
  }
  for (const [pageIndex, page] of plan.pages.entries()) for (const [componentIndex, component] of page.components.entries()) {
    if (!component.grid || component.table?.role !== "body") continue;
    const columns = relevantColumns(component, fields);
    if (!columns) {
      for (const context of cells.entries(pageIndex, componentIndex)) if (context.address.columnIndex < component.table.columnKeys.length) keep(context);
      continue;
    }
    if (!columns.length) continue;
    for (let rowIndex = 0; rowIndex < component.grid.cells.length; rowIndex++) for (const columnIndex of columns) {
      keep(cells.resolve({ pageIndex, componentIndex, rowIndex, columnIndex }));
    }
  }
  return result;
}
/** Reflow changes coordinates; history targets are resolved by business source every time. */
export function relocateReportCellEdits(plan: RenderPlan, edits: readonly ReportCellEdit[], value: "previousValue" | "value"): ReportCellInput[] {
  const index = indexSessionContexts(plan, edits), resolve = createReportCellResolver(plan);
  return edits.map((edit) => {
    const context = edit.source ? index.get(reportCellEditKey(edit)) : resolve(edit.address);
    if (!context || reportCellEditKey(context) !== reportCellEditKey(edit)) throw new ReportCellEditError("missing");
    return { address: { ...context.address }, value: edit[value] };
  });
}
