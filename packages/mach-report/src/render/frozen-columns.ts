import type { GridLayout } from "./grid-geometry";

const MAX_FROZEN_FRACTION = 0.8;

/** Leave a readable lane for ordinary columns when the grid extends beyond the viewport. */
export function frozenColumnBudget(columns: GridLayout["columns"], viewportWidthMm: number): number {
  const last = columns[columns.length - 1];
  const width = last ? last.pos + last.size : 0;
  return viewportWidthMm > 0 && width > viewportWidthMm ? viewportWidthMm * MAX_FROZEN_FRACTION : Infinity;
}

export function frozenColumnCount(columns: GridLayout["columns"], requested: number | undefined, viewportWidthMm: number): number {
  const limit = Math.min(columns.length, Math.max(0, Math.min(20, Math.floor(requested ?? 0))) || 0);
  const budget = frozenColumnBudget(columns, viewportWidthMm);
  for (let column = 0; column < limit; column++) {
    const { pos, size } = columns[column]!;
    if (pos + size > budget) return column;
  }
  return limit;
}
