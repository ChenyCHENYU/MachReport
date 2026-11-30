interface TreeIssue { path: string; message: string }
interface TreeCollection { components: Set<unknown>; invalidContainer?: string }
interface Budget { nodes: number; collection?: TreeCollection }
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object"; }
function invalidContainer(budget: Budget, path: string): void {
  if (budget.collection) budget.collection.invalidContainer ??= path;
}
function visitRows(cells: unknown[], path: string, depth: number, ancestors: Set<object>, budget: Budget): TreeIssue | undefined {
  for (const [ri, row] of cells.entries()) {
    if (!Array.isArray(row)) { invalidContainer(budget, `${path}.grid.cells.${ri}`); continue; }
    for (const [ci, cell] of row.entries()) {
      if (++budget.nodes > 1_000_000) return { path, message: "组件树超过100万个结构节点预算" };
      if (!object(cell)) continue;
      const children = cell.children;
      if (!Array.isArray(children)) {
        if (children != null) invalidContainer(budget, `${path}.grid.cells.${ri}.${ci}.children`);
        continue;
      }
      for (const [ki, child] of children.entries()) {
        const issue = visit(child, `${path}.grid.cells.${ri}.${ci}.children.${ki}`, depth + 1, ancestors, budget);
        if (issue) return issue;
      }
    }
  }
}
function visit(value: unknown, path: string, depth: number, ancestors: Set<object>, budget: Budget): TreeIssue | undefined {
  if (++budget.nodes > 1_000_000) return { path, message: "组件树超过100万个结构节点预算" };
  budget.collection?.components.add(value);
  if (!object(value)) return;
  if (depth > 64) return { path, message: "组件嵌套超过64层预算" };
  if (ancestors.has(value)) return { path, message: "组件树包含循环引用" };
  if (!object(value.grid)) return;
  if (!Array.isArray(value.grid.cells)) {
    if (value.grid.cells != null) invalidContainer(budget, `${path}.grid.cells`);
    return;
  }
  ancestors.add(value);
  try {
    return visitRows(value.grid.cells, path, depth, ancestors, budget);
  } finally { ancestors.delete(value); }
}
export function componentTreeIssue(components: unknown[], path = "$.components", budget: Budget = { nodes: 0 }): TreeIssue | undefined {
  for (const [index, component] of components.entries()) {
    const issue = visit(component, `${path}.${index}`, 0, new Set(), budget);
    if (issue) return issue;
  }
}
export function renderTreeIssue(pages: unknown[], collection?: TreeCollection, range = { start: 0, end: pages.length - 1 }): TreeIssue | undefined {
  const budget = { nodes: 0, collection };
  for (let index = range.start; index <= range.end; index++) {
    const page = pages[index];
    if (!object(page) || !Array.isArray(page.components)) { invalidContainer(budget, `$.pages.${index}.components`); continue; }
    const issue = componentTreeIssue(page.components, `$.pages.${index}.components`, budget);
    if (issue) return issue;
  }
}
/** Optional internal collection reuses this guarded traversal without skipping repeated-node budgets. */
export function assertBoundedRenderTree(plan: { pages: unknown[] }, collection?: TreeCollection, range?: { start: number; end: number }): void {
  const issue = renderTreeIssue(plan.pages, collection, range);
  if (issue) throw new TypeError(`${issue.path}: ${issue.message}`);
}
