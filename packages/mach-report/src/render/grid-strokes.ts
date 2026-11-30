import type { ComponentStyle, PlanComponent } from "../schema/render-plan";
import type { GridCellBox, GridEdge, GridLayout } from "./grid-geometry";
import { mergeComponentStyles, resolveBoxBorders, resolveStroke, type BoxBorders } from "./style";

export interface GridStroke extends GridEdge { color: string; widthPt: number }

const BORDER_KEYS = ["borderTop", "borderRight", "borderBottom", "borderLeft", "borderColor", "lineColor", "lineWidthPt"] as const;
type Stroke = ReturnType<typeof resolveStroke>;
interface ResolvedBorder { sides: BoxBorders; stroke: Stroke }
type BoundaryChanges = Map<number, Set<number>>;
interface BoundaryStyles { base: ResolvedBorder; overrides: ReadonlyMap<number, ResolvedBorder>; present?: ReadonlySet<number> }
type BorderSide = Exclude<keyof BoxBorders, "inner">;

function legacyStrokes(layout: GridLayout, comp: PlanComponent): GridStroke[] {
  const borders = resolveBoxBorders(comp.style);
  const edges: GridEdge[] = borders.inner ? [...layout.edges] : [];
  if (borders.top) edges.push({ kind: "h", pos: 0, from: 0, to: comp.widthMm });
  if (borders.bottom) edges.push({ kind: "h", pos: comp.heightMm, from: 0, to: comp.widthMm });
  if (borders.left) edges.push({ kind: "v", pos: 0, from: 0, to: comp.heightMm });
  if (borders.right) edges.push({ kind: "v", pos: comp.widthMm, from: 0, to: comp.heightMm });
  const stroke = resolveStroke(comp.style);
  return edges.map((edge) => ({ ...edge, ...stroke }));
}

function putStroke(edges: Map<string, GridStroke>, key: string, edge: GridStroke): void {
  const previous = edges.get(key);
  // 相邻单元格共边只画一次；更粗的显式边框优先，同粗保留稳定的行列顺序。
  if (!previous || edge.widthPt > previous.widthPt) edges.set(key, edge);
}

function horizontal(edges: Map<string, GridStroke>, layout: GridLayout, row: number, from: number, to: number, stroke: ReturnType<typeof resolveStroke>): void {
  const pos = row < layout.rows.length ? layout.rows[row]!.pos : layout.rows[layout.rows.length - 1]!.pos + layout.rows[layout.rows.length - 1]!.size;
  for (let column = from; column < to; column++) {
    const axis = layout.columns[column]!;
    putStroke(edges, `h:${row}:${column}`, { kind: "h", pos, from: axis.pos, to: axis.pos + axis.size, ...stroke });
  }
}

function vertical(edges: Map<string, GridStroke>, layout: GridLayout, column: number, from: number, to: number, stroke: ReturnType<typeof resolveStroke>): void {
  const pos = column < layout.columns.length ? layout.columns[column]!.pos : layout.columns[layout.columns.length - 1]!.pos + layout.columns[layout.columns.length - 1]!.size;
  for (let row = from; row < to; row++) {
    const axis = layout.rows[row]!;
    putStroke(edges, `v:${column}:${row}`, { kind: "v", pos, from: axis.pos, to: axis.pos + axis.size, ...stroke });
  }
}

function cellStrokes(edges: Map<string, GridStroke>, layout: GridLayout, box: Pick<GridCellBox, "ri" | "ci" | "cell">, style: ComponentStyle | undefined): void {
  const right = Math.min(layout.columns.length, box.ci + (box.cell.colSpan ?? 1));
  const bottom = Math.min(layout.rows.length, box.ri + (box.cell.rowSpan ?? 1));
  const merged = mergeComponentStyles(style, box.cell.style);
  const borders = resolveBoxBorders(merged), stroke = resolveStroke(merged);
  if (borders.top) horizontal(edges, layout, box.ri, box.ci, right, stroke);
  if (borders.bottom) horizontal(edges, layout, bottom, box.ci, right, stroke);
  if (borders.left) vertical(edges, layout, box.ci, box.ri, bottom, stroke);
  if (borders.right) vertical(edges, layout, right, box.ri, bottom, stroke);
}

function mergedStrokes(edges: Map<string, GridStroke>): GridStroke[] {
  const sorted = [...edges.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.pos - b.pos || a.from - b.from);
  const result: GridStroke[] = [];
  for (const edge of sorted) appendStroke(result, edge);
  return result;
}

function appendStroke(result: GridStroke[], edge: GridStroke): void {
  const previous = result[result.length - 1];
  if (previous && previous.kind === edge.kind && previous.pos === edge.pos && Math.abs(previous.to - edge.from) < 0.000001 && previous.color === edge.color && previous.widthPt === edge.widthPt) previous.to = edge.to;
  else result.push({ ...edge });
}

function resolvedBorder(style: ComponentStyle | undefined): ResolvedBorder {
  return { sides: resolveBoxBorders(style), stroke: resolveStroke(style) };
}

function changedSegment(lines: BoundaryChanges, boundary: number, segment: number): void {
  let segments = lines.get(boundary);
  if (!segments) { segments = new Set(); lines.set(boundary, segments); }
  segments.add(segment);
}

function preferredStroke(before: Stroke | undefined, after: Stroke | undefined): Stroke | undefined {
  if (!before) return after;
  // The earlier cell is inserted first by the general algorithm; equal widths keep that stroke.
  return after && after.widthPt > before.widthPt ? after : before;
}

function strokeAt(styles: BoundaryStyles, cell: number, side: BorderSide): Stroke | undefined {
  const entry = styles.overrides.get(cell) ?? styles.base;
  return entry.sides[side] ? entry.stroke : undefined;
}

function sharedStroke(styles: BoundaryStyles, before: number | undefined, after: number | undefined, beforeSide: BorderSide, afterSide: BorderSide): Stroke | undefined {
  const left = before === undefined ? undefined : strokeAt(styles, before, beforeSide);
  const right = after === undefined ? undefined : strokeAt(styles, after, afterSide);
  // The general path visits actual cells before implicit cells, then keeps the earlier equal-weight stroke.
  return styles.present && after !== undefined && styles.present.has(after) && before !== undefined && !styles.present.has(before)
    ? preferredStroke(right, left) : preferredStroke(left, right);
}

function sweepBoundaries(result: GridStroke[], layout: GridLayout, kind: GridStroke["kind"], styles: BoundaryStyles, changes: BoundaryChanges): void {
  const horizontal = kind === "h", columns = layout.columns.length;
  const positions = horizontal ? layout.rows : layout.columns, along = horizontal ? layout.columns : layout.rows;
  const beforeSide = horizontal ? "bottom" : "right", afterSide = horizontal ? "top" : "left";
  const cellIndex = (line: number, segment: number) => horizontal ? line * columns + segment : segment * columns + line;
  const { base } = styles;
  for (let line = 0; line <= positions.length; line++) {
    const last = positions[positions.length - 1]!;
    const pos = positions[line]?.pos ?? last.pos + last.size;
    const hasBefore = line > 0, hasAfter = line < positions.length;
    const defaults = hasBefore && base.sides[beforeSide] || hasAfter && base.sides[afterSide] ? base.stroke : undefined;
    const emit = (stroke: Stroke | undefined, from: number, end: number) => {
      if (!stroke || from >= end) return;
      const tail = along[end - 1]!;
      appendStroke(result, { kind, pos, from: along[from]!.pos, to: tail.pos + tail.size, ...stroke });
    };
    let start = 0;
    for (const segment of [...(changes.get(line) ?? [])].sort((a, b) => a - b)) {
      emit(defaults, start, segment);
      const before = hasBefore ? cellIndex(line - 1, segment) : undefined;
      const after = hasAfter ? cellIndex(line, segment) : undefined;
      emit(sharedStroke(styles, before, after, beforeSide, afterSide), segment, segment + 1);
      start = segment + 1;
    }
    emit(defaults, start, along.length);
  }
}

/** Border overrides only split affected segments of an unmerged grid, including implicit cells. */
function sparseStrokes(layout: GridLayout, comp: PlanComponent): GridStroke[] | undefined {
  const { rows, columns, cells } = layout;
  if (!rows.length || !columns.length) return;
  if ([...rows, ...columns].some(axis => !Number.isFinite(axis.size) || axis.size <= 0)) return;
  const present = cells.length < rows.length * columns.length ? new Set<number>() : undefined;
  const limit = present ? cells.length : Math.max(4, Math.floor(cells.length / 16));
  const horizontal: BoundaryChanges = new Map(), vertical: BoundaryChanges = new Map();
  const overrides = new Map<number, ResolvedBorder>();
  for (const { cell, ri, ci } of cells) {
    if ((cell.rowSpan ?? 1) !== 1 || (cell.colSpan ?? 1) !== 1) return;
    const index = ri * columns.length + ci;
    present?.add(index);
    if (!cell.style || !BORDER_KEYS.some(key => Object.prototype.propertyIsEnumerable.call(cell.style, key))) continue;
    if (overrides.size >= limit) return;
    overrides.set(index, resolvedBorder(mergeComponentStyles(comp.style, cell.style)));
    changedSegment(horizontal, ri, ci);
    changedSegment(horizontal, ri + 1, ci);
    changedSegment(vertical, ci, ri);
    changedSegment(vertical, ci + 1, ri);
  }
  const result: GridStroke[] = [], styles = { base: resolvedBorder(comp.style), overrides, present };
  sweepBoundaries(result, layout, "h", styles, horizontal);
  sweepBoundaries(result, layout, "v", styles, vertical);
  return result;
}

/** 三个视觉出口共用边线：旧默认网格走快路径，声明单元格边框时保留单边、颜色和合并跨度。 */
export function resolveGridStrokes(layout: GridLayout, comp: PlanComponent): GridStroke[] {
  if (!layout.cells.some(({ cell }) => cell.style && BORDER_KEYS.some(key => cell.style![key] !== undefined))) return legacyStrokes(layout, comp);
  const sparse = sparseStrokes(layout, comp);
  if (sparse) return sparse;
  const edges = new Map<string, GridStroke>(), occupied = new Set<number>();
  const columns = layout.columns.length;
  for (const box of layout.cells) {
    cellStrokes(edges, layout, box, comp.style);
    const bottom = Math.min(layout.rows.length, box.ri + (box.cell.rowSpan ?? 1));
    const right = Math.min(columns, box.ci + (box.cell.colSpan ?? 1));
    for (let row = box.ri; row < bottom; row++) for (let column = box.ci; column < right; column++) occupied.add(row * columns + column);
  }
  // 稀疏手写网格的隐式空格沿用默认边框，不因某一格声明样式而丢失其他区域。
  for (let row = 0; row < layout.rows.length; row++) for (let column = 0; column < columns; column++) {
    if (!occupied.has(row * columns + column)) cellStrokes(edges, layout, { ri: row, ci: column, cell: {} }, comp.style);
  }
  return mergedStrokes(edges);
}
