import type { GridCell, PlanGrid } from "../schema/render-plan";

export interface GridCellBox {
  ri: number;
  ci: number;
  cell: GridCell;
  /** 相对组件左上角（mm，顶点原点） */
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
}

/** 网格线段：kind="h" 为水平线（pos=y，from/to=x 区间）；"v" 为垂直线（pos=x，from/to=y 区间） */
export interface GridEdge {
  kind: "h" | "v";
  pos: number;
  from: number;
  to: number;
}

export interface GridLayout {
  columns: { pos: number; size: number }[];
  rows: { pos: number; size: number }[];
  cells: GridCellBox[];
  /** 内部网格线段（不含外框；已跳过被 colSpan/rowSpan 跨越的边界，相邻段已合并） */
  edges: GridEdge[];
}

function cumulate(sizesMm: number[], totalMm: number): { pos: number; size: number }[] {
  const n = sizesMm.length;
  if (n === 0) return [];
  const sum = sizesMm.reduce((s, v) => s + v, 0);
  const scale = sum > 0 && totalMm > 0 ? totalMm / sum : 1;
  const out: { pos: number; size: number }[] = [];
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const size = Math.max(0, sizesMm[i]! * scale);
    out.push({ pos: acc, size });
    acc += size;
  }
  return out;
}

/** 行、列采用同一套显式尺寸 / 均分规则，避免两条轴的几何处理分叉。 */
function resolveAxis(sizesMm: number[] | undefined, totalMm: number, count: number) {
  return sizesMm?.length ? cumulate(sizesMm, totalMm) : Array.from({ length: count }, (_, index) => ({
    pos: totalMm * index / count,
    size: totalMm / count
  }));
}

interface BlockedSpan { start: number; end: number }
type BlockedEdges = Map<number, BlockedSpan[]>;

/** Each merge removes one interval from each internal boundary it crosses. */
function blockEdges(edges: BlockedEdges, first: number, end: number, span: BlockedSpan): void {
  for (let boundary = first + 1; boundary < end; boundary++) {
    const blocked = edges.get(boundary);
    if (blocked) blocked.push(span);
    else edges.set(boundary, [span]);
  }
}

function appendEdges(edges: GridEdge[], kind: GridEdge["kind"], boundaries: number, along: number,
  position: (index: number) => number, alongPosition: (index: number) => number, blocked: BlockedEdges): void {
  if (!along) return;
  for (let boundary = 1; boundary < boundaries; boundary++) {
    const spans = blocked.get(boundary);
    if (!spans) {
      edges.push({ kind, pos: position(boundary), from: alongPosition(0), to: alongPosition(along) });
      continue;
    }
    spans.sort((a, b) => a.start - b.start);
    let next = 0;
    for (const { start, end } of spans) {
      if (start > next) edges.push({ kind, pos: position(boundary), from: alongPosition(next), to: alongPosition(start) });
      next = Math.max(next, end);
    }
    if (next < along) edges.push({ kind, pos: position(boundary), from: alongPosition(next), to: alongPosition(along) });
  }
}

/**
 * 网格几何统一解析（DOM/Canvas/PDF 三后端共用，单位真相源）：
 * - 列宽：优先 colWidthsMm（等比缩放至组件宽），否则按列数均分
 * - 行高：优先 rowHeightsMm（等比缩放至组件高），否则按行数均分
 * - colSpan/rowSpan：按列保留占用终止行，跨度取起止行列差；越界收敛到网格内
 * - 行内 null/undefined 单元格视为占 1 列的空单元格（与 DOM 表格行为一致）
 * - edges：内部网格线段，跳过被 span 跨越的边界（合并单元格中间无线）
 * 产出为组件左上角顶点原点的 mm 坐标，各后端自行换算 px/pt。
 */
export function resolveGridLayout(
  grid: PlanGrid,
  compWidthMm: number,
  compHeightMm: number
): GridLayout {
  const rowsRaw = grid.cells ?? [];
  const rowCount = Math.max(rowsRaw.length, 1);
  const colCount =
    grid.colWidthsMm?.length ??
    rowsRaw.reduce((count, row) => Math.max(count, Array.isArray(row) ? row.length : 0), 1);

  const widths = resolveAxis(grid.colWidthsMm, compWidthMm, colCount);
  const colPos = (ci: number): number =>
    ci <= 0
      ? 0
      : ci >= colCount
        ? widths[widths.length - 1]!.pos + widths[widths.length - 1]!.size
        : widths[ci]!.pos;

  const heights = resolveAxis(grid.rowHeightsMm, compHeightMm, rowCount);
  const rowPos = (ri: number): number =>
    ri <= 0
      ? 0
      : ri >= rowCount
        ? heights[heights.length - 1]!.pos + heights[heights.length - 1]!.size
        : heights[ri]!.pos;

  const occupiedUntil = new Array<number>(colCount).fill(0);
  const cells: GridCellBox[] = [];
  const vertical: BlockedEdges = new Map(), horizontal: BlockedEdges = new Map();

  rowsRaw.forEach((row, ri) => {
    if (!Array.isArray(row)) return;
    let ci = 0;
    for (const cell of row) {
      while (ci < colCount && occupiedUntil[ci]! > ri) ci++;
      if (ci >= colCount) break;
      const colSpan = Math.max(1, Math.min(cell?.colSpan ?? 1, colCount - ci));
      const rowSpan = Math.max(1, cell?.rowSpan ?? 1);
      const rowEnd = Math.min(rowCount, ri + rowSpan);
      const colEnd = Math.min(colCount, ci + colSpan);
      if (rowEnd > ri + 1) {
        for (let column = ci; column < colEnd; column++) occupiedUntil[column] = Math.max(occupiedUntil[column]!, rowEnd);
        blockEdges(horizontal, ri, rowEnd, { start: ci, end: colEnd });
      }
      if (colEnd > ci + 1) blockEdges(vertical, ci, colEnd, { start: ri, end: rowEnd });
      const xMm = colPos(ci);
      const yMm = rowPos(ri);
      cells.push({
        ri,
        ci,
        cell: cell ?? {},
        xMm,
        yMm,
        widthMm: colPos(colEnd) - xMm,
        heightMm: rowPos(rowEnd) - yMm
      });
      ci = colEnd;
    }
  });

  // Subtract the merged spans; even unspecified cells retain the grid's default lines.
  const edges: GridEdge[] = [];
  appendEdges(edges, "v", colCount, rowCount, colPos, rowPos, vertical);
  appendEdges(edges, "h", rowCount, colCount, rowPos, colPos, horizontal);
  return { columns: widths, rows: heights, cells, edges };
}
