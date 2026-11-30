import type { PlanComponent } from "../schema/render-plan";
import type { GridLayout } from "./grid-geometry";

const MIN_BODY_ROOM_PX = 64;

export function frozenHeaderBudget(viewportHeightPx: number, pixelsPerMm: number): number {
  return Math.max(0, (viewportHeightPx - MIN_BODY_ROOM_PX) / pixelsPerMm);
}

/** The first standalone row includes all of its vertically merged anchors. */
export function frozenHeaderHeight(component: PlanComponent, layout?: GridLayout): number {
  if (component.style?.rotateDeg) return 0;
  if (component.table) return component.table.role === "header" ? component.heightMm : 0;
  if (!layout) return 0;
  let height = layout.rows[0]?.size ?? 0;
  for (const cell of layout.cells) {
    if (cell.ri !== 0) break;
    height = Math.max(height, cell.heightMm);
  }
  return height;
}

export function fittingHeaderHeight(heightMm: number, limitMm: number): number {
  return heightMm <= limitMm ? heightMm : 0;
}
