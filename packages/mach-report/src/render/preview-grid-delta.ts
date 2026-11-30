import type { ComponentStyle, GridCell, PlanComponent, PlanPage, PlanTableFragment, RenderPlan } from "../schema/render-plan";
import { gridCellAlignment } from "./cell-style";

interface TextEdit { column: number; before: GridCell; after: GridCell }
export interface GridTextDelta { componentIndex: number; cells: TextEdit[] }
type ApplyWindowDelta = (changes: readonly GridTextDelta[]) => boolean;
interface TextPatchState { window?: ApplyWindowDelta; page?: PlanPage }

/** The core renderer and Vue preview can be built in different bundles. */
const TEXT_PATCH = Symbol.for("@agile-team/mach-report/preview-grid-text-delta");
type RenderedPage = HTMLElement & { [TEXT_PATCH]?: TextPatchState };
const CELL_TEXT_FIELDS = new Set(["text", "rawText", "value"]);
const PAGE_FIELDS = new Set(["components"]);
const COMPONENT_FIELDS = new Set(["grid", "table"]);
const GRID_FIELDS = new Set(["cells"]);
const TABLE_FIELDS = new Set(["source"]);
const RECEIPT_FIELDS = new Set(["revision", "sourceToken"]);

function sameExcept(before: object, after: object, omitted: ReadonlySet<string>): boolean {
  const left = before as Record<string, unknown>, right = after as Record<string, unknown>;
  return Object.keys(left).every(key => omitted.has(key) || Object.is(left[key], right[key]))
    && Object.keys(right).every(key => omitted.has(key) || Object.is(right[key], left[key]));
}

function editableText(cell: GridCell): boolean {
  return !cell.formula && !cell.derived && !cell.children?.length && !cell.richParagraphs?.length && !cell.dataBar;
}

function sameCellPaint(before: GridCell, after: GridCell, style: ComponentStyle | undefined): boolean {
  return editableText(before) && editableText(after) && sameExcept(before, after, CELL_TEXT_FIELDS)
    && gridCellAlignment(style, before) === gridCellAlignment(style, after);
}

function simpleColumns(before: readonly (GridCell | null)[], after: readonly (GridCell | null)[], style: ComponentStyle | undefined): TextEdit[] | undefined {
  if (before.length !== after.length) return;
  const changes: TextEdit[] = [];
  for (const [column, old] of before.entries()) {
    const value = after[column];
    // Addressable generated rows use one physical anchor per source cell.
    if ((old?.colSpan ?? 1) !== 1 || (old?.rowSpan ?? 1) !== 1) return;
    if (old === value) continue;
    if (!old || !value || !sameCellPaint(old, value, style)) return;
    changes.push({ column, before: old, after: value });
  }
  return changes;
}

function sameTablePaint(before: PlanTableFragment, after: PlanTableFragment | undefined): boolean {
  if (before === after) return true;
  return !!after?.source && !!before.source && sameExcept(before, after, TABLE_FIELDS)
    && sameExcept(before.source, after.source, RECEIPT_FIELDS);
}

function rowDelta(before: PlanComponent, after: PlanComponent): TextEdit[] | undefined {
  const table = before.table;
  if (table?.role !== "body" || before.style?.rotateDeg || !sameExcept(before, after, COMPONENT_FIELDS) || !sameTablePaint(table, after.table)) return;
  const a = before.grid, b = after.grid;
  if (a && a === b) return [];
  if (!a || !b || a.cells.length !== 1 || b.cells.length !== 1 || !sameExcept(a, b, GRID_FIELDS)) return;
  const old = a.cells[0], next = b.cells[0];
  if (old && next) return simpleColumns(old, next, before.style);
}

function pageDelta(before: PlanPage, after: PlanPage): GridTextDelta[] | undefined {
  const a = before.components, b = after.components;
  if (a.length !== b.length || !sameExcept(before, after, PAGE_FIELDS)) return;
  const changes: GridTextDelta[] = [];
  for (const [componentIndex, source] of a.entries()) {
    const next = b[componentIndex];
    if (source === next) continue;
    if (!source || !next) return;
    const cells = rowDelta(source, next);
    if (!cells) return;
    if (cells.length) changes.push({ componentIndex, cells });
  }
  return changes;
}

/** Plain body text changes do not change row/column ownership or header descriptions. */
export function samePreviewPageStructure(before: PlanPage, after: PlanPage): boolean {
  return before === after || pageDelta(before, after) !== undefined;
}

export function samePreviewGridStructure(before: RenderPlan, after: RenderPlan): boolean {
  if (before.pages.length !== after.pages.length) return false;
  return before.pages.every((page, index) => {
    const next = after.pages[index];
    return !!next && samePreviewPageStructure(page, next);
  });
}

export function previewTextPayload(cell: HTMLElement): HTMLElement | undefined {
  const payload = cell.firstElementChild;
  if (payload instanceof HTMLElement && payload.className === "mr-cell-content" && cell.childElementCount === 1) return payload;
}

export function writePreviewPayload(payload: HTMLElement, text: string): void {
  if (payload.firstElementChild || payload.textContent !== text) payload.textContent = text;
}

function applyStaticDelta(element: HTMLElement, changes: readonly GridTextDelta[]): boolean {
  const cells: Array<{ payload: HTMLElement; text: string }> = [];
  for (const delta of changes) {
    const component = element.querySelector(`[data-mr-component-index="${delta.componentIndex}"]`);
    for (const change of delta.cells) {
      const cell = component?.querySelector<HTMLElement>(`td[data-mr-row-index="0"][data-mr-column-index="${change.column}"]`);
      const payload = cell && previewTextPayload(cell);
      if (!payload) return false;
      cells.push({ payload, text: change.after.text ?? "" });
    }
  }
  cells.forEach(({ payload, text }) => writePreviewPayload(payload, text));
  return true;
}

export function bindWindowTextDelta(element: HTMLElement, apply: ApplyWindowDelta): void {
  (element as RenderedPage)[TEXT_PATCH] = { window: apply };
}

export function patchPreviewGridText(element: HTMLElement, before: PlanPage, after: PlanPage): boolean {
  const page = element as RenderedPage, state = page[TEXT_PATCH];
  const changes = pageDelta(before, after);
  if (!changes || !(state?.window ? state.window(changes) : applyStaticDelta(page, changes))) return false;
  if (state) state.page = after;
  else page[TEXT_PATCH] = { page: after };
  return true;
}

export function previewGridTextPatched(element: HTMLElement, page: PlanPage | undefined): boolean {
  return !!page && (element as RenderedPage)[TEXT_PATCH]?.page === page;
}
