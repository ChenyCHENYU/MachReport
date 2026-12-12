import { resolveGridLayout, type GridCellBox, type ListColumn, type ListComponent, type ReportTemplate } from "@agile-team/mach-report";

/** Keep designer controls consistent with the layout engine's omitted-value policy. */
export function bodyAlignment(column: ListColumn, list: ListComponent): NonNullable<ListColumn["align"]> {
  return column.align ?? column.style?.align ?? list.align ?? "auto";
}

export function synchronizeColumnWidths(page: ReportTemplate["pages"][number], list: ListComponent): void {
  const widths = list.columns.map(column => column.widthMm);
  if (list.headerGrid) list.headerGrid.colWidthsMm = widths;
  if (page.layout !== "wide" || !widths.every(width => Number.isFinite(width) && width > 0)) return;
  list.widthMm = widths.reduce((sum, width) => sum + width, 0);
  page.widthMm = Math.max(...page.components.map(component => component.leftMm + component.widthMm)) + (page.marginRightMm ?? 0);
}

/** The last covering cell is the editable header for a business column. */
export function columnHeaderCells(list: ListComponent): GridCellBox[] {
  const headers: GridCellBox[] = [];
  if (!list.headerGrid) return headers;
  for (const box of resolveGridLayout(list.headerGrid, list.widthMm, 100).cells) {
    const end = Math.min(list.columns.length, box.ci + (box.cell.colSpan ?? 1));
    for (let index = box.ci; index < end; index++) headers[index] = box;
  }
  return headers;
}

export function setColumnHeaderAlignments(list: ListComponent, indices: number[], align: NonNullable<ListColumn["headerAlign"]>): void {
  const headers = columnHeaderCells(list);
  const affected = new Set(indices);
  const merged = new Set<GridCellBox>();
  for (const index of indices) {
    const box = headers[index];
    if (box) merged.add(box);
  }
  for (const { ci, cell } of merged) {
    cell.style = { ...cell.style, align };
    const end = Math.min(list.columns.length, ci + (cell.colSpan ?? 1));
    for (let index = ci; index < end; index++) affected.add(index);
  }
  for (const index of affected) {
    const column = list.columns[index];
    if (!column) continue;
    column.headerAlign = align;
    if (column.headerStyle?.align !== undefined) column.headerStyle = { ...column.headerStyle, align };
  }
}
