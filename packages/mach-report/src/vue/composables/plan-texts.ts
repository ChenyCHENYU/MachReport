import type { GridCell, PlanComponent, PlanGrid, RenderPlan } from "../../schema/render-plan";
import { isImageBackedComponent, isRichText } from "../../schema/render-plan";

export interface PlanTextTarget { componentIndex: number; rowIndex?: number; columnIndex?: number }
export interface PlanTextPosition { componentIndex: number; gridRow?: number }
interface TextWork { value: string | PlanComponent; target: PlanTextTarget; position?: PlanTextPosition }
const SHAPE_KINDS = new Set(["line", "rect", "ellipse", "chart"]);

/** Stream physical anchors without constructing an entire grid layout during a search slice. */
function* gridCells(grid: PlanGrid, startRow: number): Generator<{ cell: GridCell | null | undefined; rowIndex: number; columnIndex: number; seekable: boolean }> {
  const columns = grid.colWidthsMm?.length ?? grid.cells.reduce((count, row) => Math.max(count, row?.length ?? 0), 1);
  const occupiedUntil = new Map<number, number>();
  let lastSpanEnd = 0;
  for (let rowIndex = startRow; rowIndex < grid.cells.length; rowIndex++) {
    // Once the last span expires, a lookup can safely resume at this row again.
    if (occupiedUntil.size && rowIndex >= lastSpanEnd) occupiedUntil.clear();
    const row = grid.cells[rowIndex];
    let columnIndex = 0;
    for (const cell of row ?? []) {
      while (columnIndex < columns && (occupiedUntil.get(columnIndex) ?? 0) > rowIndex) columnIndex++;
      if (columnIndex >= columns) break;
      const span = Math.max(1, Math.min(cell?.colSpan ?? 1, columns - columnIndex));
      // Restart only at a row boundary with no earlier rowspan state to reconstruct.
      const seekable = columnIndex === 0 && occupiedUntil.size === 0;
      const rowSpan = cell?.rowSpan ?? 1;
      if (rowSpan > 1) {
        const end = rowIndex + rowSpan;
        lastSpanEnd = Math.max(lastSpanEnd, end);
        for (let column = columnIndex; column < columnIndex + span; column++) occupiedUntil.set(column, Math.max(occupiedUntil.get(column) ?? 0, end));
      }
      yield { cell, rowIndex, columnIndex, seekable };
      columnIndex += span;
    }
  }
}
function* richTextContent(paragraphs: NonNullable<PlanComponent["richParagraphs"]>): Generator<string> {
  for (const paragraph of paragraphs) {
    let text = "";
    for (const segment of paragraph.segments ?? []) text += (segment.kind === "field" ? segment.field : segment.text) ?? "";
    yield text;
  }
}
function* gridContent(grid: PlanGrid, parent: PlanTextTarget, startRow = 0): Generator<TextWork> {
  for (const { cell, rowIndex, columnIndex, seekable } of gridCells(grid, startRow)) {
    const target = parent.rowIndex === undefined ? { ...parent, rowIndex, columnIndex } : parent;
    if (seekable && parent.rowIndex === undefined) yield { value: "", target, position: { componentIndex: parent.componentIndex, gridRow: rowIndex } };
    const texts = cell?.richParagraphs?.length ? richTextContent(cell.richParagraphs) : [cell?.text ?? ""];
    for (const value of texts) yield { value, target };
    for (const value of cell?.children ?? []) yield { value, target };
  }
}
function* textContent(comp: PlanComponent): Generator<string> {
  if (isRichText(comp)) yield* richTextContent(comp.richParagraphs!);
  else if (comp.lines?.length) yield* comp.lines;
  else yield comp.text ?? "";
}
function* componentWork(components: PlanComponent[], start?: PlanTextPosition): Generator<TextWork> {
  for (let componentIndex = start?.componentIndex ?? 0; componentIndex < components.length; componentIndex++) {
    yield { value: components[componentIndex]!, target: { componentIndex }, position: { componentIndex } };
  }
}
function* textWork(comp: PlanComponent, target: PlanTextTarget): Generator<TextWork> {
  for (const value of textContent(comp)) yield { value, target };
}

/** Match the DOM branch/text-node order, retaining a real cell anchor for clipped search results. */
function* componentTexts(components: PlanComponent[], start?: PlanTextPosition): Generator<{ text: string; target: PlanTextTarget; position?: PlanTextPosition }> {
  const stack: Iterator<TextWork>[] = [componentWork(components, start)];
  while (stack.length > 0) {
    const next = stack[stack.length - 1]!.next();
    if (next.done) { stack.pop(); continue; }
    const { value, target, position } = next.value;
    if (typeof value === "string") { yield { text: value, target, position }; continue; }
    yield { text: "", target, position };
    if (isImageBackedComponent(value)) continue;
    if (value.kind === "text") stack.push(textWork(value, target));
    else if (value.grid) stack.push(gridContent(value.grid, target, position?.componentIndex === start?.componentIndex ? start?.gridRow : undefined));
    else if (!SHAPE_KINDS.has(value.kind)) yield { text: value.fallbackText ?? "", target };
  }
}

/** The scan also yields sparse pages, preserving cancellation with bounded search slices. */
export function* pageTexts(plan: RenderPlan, start = 0, end = plan.pages.length, position?: PlanTextPosition): Generator<{ text: string; pageIndex: number; target?: PlanTextTarget; position?: PlanTextPosition }> {
  for (let pageIndex = start; pageIndex < end; pageIndex++) {
    for (const item of componentTexts(plan.pages[pageIndex]!.components, pageIndex === start ? position : undefined)) yield { ...item, pageIndex };
    yield { text: "", pageIndex };
  }
}
