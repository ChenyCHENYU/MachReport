import type { PlanComponent, PlanGrid } from "../schema/render-plan";

/** Count populated cells, including grids nested inside a cell. Covered slots are null. */
export function countGridCells(grid: PlanGrid): number {
  let count = 0;
  grid.cells.forEach(row => row.forEach(cell => {
    if (!cell) return;
    count++;
    const children = cell.children;
    if (children) count += countComponentCells(children);
  }));
  return count;
}

export function countComponentCells(components: readonly PlanComponent[]): number {
  return components.reduce((total, { grid }) => total + (grid ? countGridCells(grid) : 0), 0);
}
