import type { PlanComponent, PlanGrid } from "../schema/render-plan";
import { resolveGridLayout, type GridCellBox, type GridLayout } from "./grid-geometry";
import { frozenColumnCount } from "./frozen-columns";
import { fittingHeaderHeight, frozenHeaderHeight } from "./frozen-headers";
import { resolveGridStrokes, type GridStroke } from "./grid-strokes";
import { previewTextPayload, writePreviewPayload, type GridTextDelta } from "./preview-grid-delta";
import { createGridViewportIndex, createGridStrokeViewportIndex, checkedViewport, type ReportViewport } from "./viewport-index";

export interface ViewportGridMount {
  grid: PlanGrid;
  component: PlanComponent;
  table: HTMLTableElement;
  rowClass: string;
  body: HTMLElement;
  drawCell(box: GridCellBox): HTMLElement;
  reuseKey(box: GridCellBox): string | undefined;
  reuseCell(cell: HTMLElement, box: GridCellBox): boolean;
  drawEdge(stroke: GridStroke): HTMLElement;
  edgeHost: HTMLElement;
}
export interface PreviewFrozenPanes {
  frozenColumns?: number;
  freezeHeaders?: boolean;
  /** Maximum physical height of the frozen header area, expressed in report millimetres. */
  maxHeaderHeightMm?: number;
}
interface TextWrite { box: GridCellBox; cell: GridCellBox["cell"]; payload?: HTMLElement }
interface MountedGrid {
  component: PlanComponent;
  textWrites(changes: GridTextDelta["cells"]): TextWrite[] | undefined;
  update(viewport: ReportViewport, retained?: { rowIndex: number; columnIndex: number }, frozen?: PreviewFrozenPanes): boolean;
}

/** Per-page lifetime: no global geometry, DOM or business-value cache. */
export function createDomViewportContext() {
  const grids: MountedGrid[] = [];
  return {
    mount(input: ViewportGridMount): void { grids.push(mountGrid(input)); },
    patchText(changes: readonly GridTextDelta[], components: readonly PlanComponent[]): boolean {
      const writes: TextWrite[] = [];
      for (const delta of changes) {
        const component = components[delta.componentIndex];
        const matching = grids.filter(grid => grid.component === component);
        const staged = matching.length === 1 ? matching[0]!.textWrites(delta.cells) : undefined;
        if (!staged) return false;
        writes.push(...staged);
      }
      for (const { box, cell, payload } of writes) {
        box.cell = cell;
        if (payload) writePreviewPayload(payload, cell.text ?? "");
      }
      return true;
    },
    update(viewport: ReportViewport, component?: PlanComponent, retained?: { rowIndex: number; columnIndex: number }, frozen?: PreviewFrozenPanes): boolean {
      checkedViewport(viewport);
      let changed = false;
      for (const grid of grids) changed = grid.update(viewport, grid.component === component ? retained : undefined, frozen) || changed;
      return changed;
    }
  };
}
function localViewport(viewport: ReportViewport, component: PlanComponent): ReportViewport {
  // One extra screen quarter avoids churn at every pixel of horizontal/vertical scrolling.
  const padX = Math.max(8, viewport.widthMm / 4), padY = Math.max(8, viewport.heightMm / 4);
  return { leftMm: viewport.leftMm - component.leftMm - padX, topMm: viewport.topMm - component.topMm - padY,
    widthMm: viewport.widthMm + 2 * padX, heightMm: viewport.heightMm + 2 * padY };
}
function rowElement(input: ViewportGridMount, rows: Map<number, HTMLTableRowElement>, index: number): HTMLTableRowElement {
  let row = rows.get(index);
  if (!row) {
    row = input.table.ownerDocument.createElement("tr"); row.className = input.rowClass; row.setAttribute("role", "row");
    row.setAttribute("aria-rowindex", String(index + 1)); row.style.cssText = "all:unset;display:contents;box-sizing:border-box";
    rows.set(index, row);
  }
  return row;
}
function reconcileCells(input: ViewportGridMount, selected: Set<GridCellBox>, cells: Map<GridCellBox, HTMLElement>, rows: Map<number, HTMLTableRowElement>): void {
  const recycled = new Map<string, HTMLElement[]>();
  for (const [box, cell] of cells) if (!selected.has(box)) {
    cell.remove(); cells.delete(box);
    const key = input.reuseKey(box);
    if (key !== undefined) {
      const pool = recycled.get(key) ?? [];
      pool.push(cell); recycled.set(key, pool);
    }
  }

  // Sort once across all panes. Insert new cells at their final position
  // so reverse scrolling never detaches an overlapping cell or its focused editor.
  const boxes = [...selected].sort((a, b) => a.ri - b.ri || a.ci - b.ci);
  const rowCells = new Map<number, HTMLElement[]>();
  for (const box of boxes) {
    let cell = cells.get(box);
    if (!cell) {
      const key = input.reuseKey(box);
      const match = key === undefined ? undefined : recycled.get(key)?.pop();
      cell = match && input.reuseCell(match, box) ? match : input.drawCell(box);
      cell.setAttribute("aria-colindex", String(box.ci + 1)); cells.set(box, cell);
    }
    const list = rowCells.get(box.ri);
    if (list) list.push(cell);
    else rowCells.set(box.ri, [cell]);
  }
  for (const [index, row] of rows) if (!rowCells.has(index)) { row.remove(); rows.delete(index); }
  const orderedRows: HTMLElement[] = [];
  for (const [index, list] of rowCells) {
    const row = rowElement(input, rows, index);
    orderChildren(row, list);
    orderedRows.push(row);
  }
  orderChildren(input.body, orderedRows);
}

function cellsChanged(selected: ReadonlySet<GridCellBox>, cells: ReadonlyMap<GridCellBox, HTMLElement>): boolean {
  if (selected.size !== cells.size) return true;
  for (const box of selected) if (!cells.has(box)) return true;
  return false;
}

function reconcileEdges(input: ViewportGridMount, strokes: GridStroke[], lines: Map<GridStroke, HTMLElement>): void {
  const visible = new Set(strokes);
  for (const [stroke, line] of lines) if (!visible.has(stroke)) {
    line.remove(); lines.delete(stroke);
  }
  const ordered = strokes.map(stroke => {
    let line = lines.get(stroke);
    if (!line) { line = input.drawEdge(stroke); lines.set(stroke, line); }
    return line;
  });
  orderChildren(input.edgeHost, ordered);
}

function orderChildren(parent: HTMLElement, elements: HTMLElement[]): void {
  let next = parent.firstElementChild;
  for (const element of elements) {
    if (element === next) next = next.nextElementSibling;
    else parent.insertBefore(element, next);
  }
}
function frozenWindows(window: ReportViewport, layout: GridLayout, panes: PreviewFrozenPanes, viewportWidthMm: number, headerHeightMm: number): ReportViewport[] {
  const windows = [window];
  const top = Math.max(0, headerHeightMm - 0.0001);
  if (top) windows.push({ ...window, topMm: 0, heightMm: top });
  const count = frozenColumnCount(layout.columns, panes.frozenColumns, viewportWidthMm);
  if (!count) return windows;
  const last = layout.columns[count - 1]!;
  const left = { ...window, leftMm: 0, widthMm: Math.max(0, last.pos + last.size - 0.0001) };
  windows.push(left);
  if (top) windows.push({ ...left, topMm: 0, heightMm: top });
  return windows;
}
function mountGrid(input: ViewportGridMount): MountedGrid {
  const layout = resolveGridLayout(input.grid, input.component.widthMm, input.component.heightMm);
  const headerHeightMm = frozenHeaderHeight(input.component, layout);
  const byAddress = new Map(layout.cells.map(box => [`${box.ri}:${box.ci}`, box]));
  const index = createGridViewportIndex(layout), cells = new Map<GridCellBox, HTMLElement>(), rows = new Map<number, HTMLTableRowElement>();
  const edges = createGridStrokeViewportIndex(resolveGridStrokes(layout, input.component));
  input.table.setAttribute("aria-rowcount", String(layout.rows.length)); input.table.setAttribute("aria-colcount", String(layout.columns.length));
  // The page owns its layout and strokes. References remain stable through text-only edits.
  const lines = new Map<GridStroke, HTMLElement>();
  function textWrites(changes: GridTextDelta["cells"]): TextWrite[] | undefined {
    const result: TextWrite[] = [];
    for (const { column, before, after } of changes) {
      const box = byAddress.get(`0:${column}`);
      if (!box || box.cell !== before) return;
      const element = cells.get(box), payload = element && previewTextPayload(element);
      if (element && !payload) return;
      result.push({ box, cell: after, payload });
    }
    return result;
  }
  return { component: input.component, textWrites, update(viewport, retained, frozen) {
    const window = localViewport(viewport, input.component);
    const activeHeaderHeight = frozen?.freezeHeaders ? fittingHeaderHeight(headerHeightMm, frozen.maxHeaderHeightMm ?? Infinity) : 0;
    const areas = frozenWindows(window, layout, frozen ?? {}, viewport.widthMm, activeHeaderHeight);
    const pinned = retained && byAddress.get(`${retained.rowIndex}:${retained.columnIndex}`);
    const boxes = index.cells(areas, pinned);
    // A frozen list header keeps its real border strokes when the body scrolls beyond its original Y position.
    const edgeWindow = activeHeaderHeight && input.component.table?.role === "header"
      ? { ...window, topMm: 0, heightMm: input.component.heightMm } : window;
    const visibleEdges = edges(edgeWindow);
    const changed = cellsChanged(boxes, cells);
    const edgesChanged = visibleEdges.length !== lines.size || visibleEdges.some(edge => !lines.has(edge));
    if (changed) reconcileCells(input, boxes, cells, rows);
    if (edgesChanged) reconcileEdges(input, visibleEdges, lines);
    return changed || edgesChanged;
  } };
}
