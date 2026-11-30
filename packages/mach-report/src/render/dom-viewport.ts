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
  reuseKey?(box: GridCellBox): string | undefined;
  reuseCell?(cell: HTMLElement, box: GridCellBox): boolean;
  drawEdges(strokes: GridStroke[]): HTMLElement[];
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
function reconcileCells(input: ViewportGridMount, boxes: GridCellBox[], cells: Map<GridCellBox, HTMLElement>, rows: Map<number, HTMLTableRowElement>): void {
  const selected = new Set(boxes), rowIds = new Set(boxes.map(box => box.ri));
  const recycled = new Map<string, HTMLElement[]>();
  for (const [box, cell] of cells) if (!selected.has(box)) {
    cell.remove(); cells.delete(box);
    const key = input.reuseKey?.(box);
    if (key !== undefined) { const pool = recycled.get(key) ?? []; pool.push(cell); recycled.set(key, pool); }
  }
  for (const [index, row] of rows) if (!rowIds.has(index)) { row.remove(); rows.delete(index); }
  for (const box of boxes) {
    let cell = cells.get(box);
    if (!cell) {
      const key = input.reuseKey?.(box), previous = key === undefined ? undefined : recycled.get(key)?.pop();
      cell = previous && input.reuseCell?.(previous, box) ? previous : input.drawCell(box);
      cell.setAttribute("aria-colindex", String(box.ci + 1)); cells.set(box, cell);
    }
    const row = rowElement(input, rows, box.ri);
    // appendChild preserves the node, editor and listeners when a cell remains visible.
    if (cell.parentElement !== row) row.appendChild(cell);
  }
  const rowCells = new Map<number, HTMLElement[]>();
  for (const box of boxes) { const list = rowCells.get(box.ri) ?? []; list.push(cells.get(box)!); rowCells.set(box.ri, list); }
  for (const [index, list] of rowCells) orderChildren(rows.get(index)!, list);
  orderChildren(input.body, [...rowIds].sort((a, b) => a - b).map(index => rows.get(index)!));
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
  let previous = "", previousEdges = "";
  function visibleBoxes(window: ReportViewport, viewportWidthMm: number, activeHeaderHeight: number, frozen?: PreviewFrozenPanes): GridCellBox[] {
    const boxes = new Set<GridCellBox>();
    for (const area of frozenWindows(window, layout, frozen ?? {}, viewportWidthMm, activeHeaderHeight)) for (const box of index.cells(area)) boxes.add(box);
    return [...boxes];
  }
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
    const boxes = visibleBoxes(window, viewport.widthMm, activeHeaderHeight, frozen), pinned = retained && byAddress.get(`${retained.rowIndex}:${retained.columnIndex}`);
    if (pinned && !boxes.includes(pinned)) boxes.push(pinned);
    boxes.sort((a, b) => a.ri - b.ri || a.ci - b.ci);
    const key = boxes.map(box => `${box.ri}:${box.ci}`).join(";");
    // A frozen list header keeps its real border strokes when the body scrolls beyond its original Y position.
    const edgeWindow = activeHeaderHeight && input.component.table?.role === "header"
      ? { ...window, topMm: 0, heightMm: input.component.heightMm } : window;
    const visibleEdges = edges(edgeWindow), edgeKey = visibleEdges.map(edge => `${edge.kind}:${edge.pos}:${edge.from}:${edge.to}`).join(";");
    const changed = key !== previous, edgesChanged = edgeKey !== previousEdges;
    if (changed) { previous = key; reconcileCells(input, boxes, cells, rows); }
    if (edgesChanged) { previousEdges = edgeKey; input.edgeHost.replaceChildren(...input.drawEdges(visibleEdges)); }
    return changed || edgesChanged;
  } };
}
