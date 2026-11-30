import { onScopeDispose, watch, type Ref } from "vue";
import type { PlanComponent, RenderPlan, ReportCellAddress } from "@agile-team/mach-report";
import { samePreviewGridStructure } from "../../render/preview-grid-delta";
import { columnLabels } from "../column-directory";

interface FragmentAddress { pageIndex: number; componentIndex: number }
interface LogicalTable {
  id: string;
  label: string;
  columns: Map<string, number>;
  shapes: WeakMap<readonly string[], readonly number[]>;
  labels: string[];
  labelIds: string[];
  headerRows: number;
  bodyRows: number;
}
interface MountedFragment {
  table: HTMLTableElement;
  group: HTMLElement;
  logical: LogicalTable;
  address: FragmentAddress;
  columns: readonly number[];
  isHeader: boolean;
  rowStart: number;
  hasRows: boolean;
}
interface MountedGrid { element: HTMLElement; labels: HTMLElement }
type FragmentGroups = Map<LogicalTable, MountedFragment[]>;
let nextPreviewGrid = 0;

function attr(element: HTMLElement, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

function columnIdentities(keys: readonly string[]): string[] {
  const counts = new Map<string, number>();
  return keys.map((field, index) => {
    const count = counts.get(field) ?? 0;
    counts.set(field, count + 1);
    return field ? JSON.stringify([field, count]) : String(index);
  });
}

function indexTables(plan: RenderPlan, prefix: string): Map<string, LogicalTable> {
  const tables = new Map<string, LogicalTable>();
  for (const page of plan.pages) for (const component of page.components) {
    const fragment = component.table;
    if (!fragment || !component.grid) continue;
    let table = tables.get(fragment.id);
    if (!table) {
      table = { id: String(tables.size + 1), label: fragment.title || fragment.source?.datasetId || fragment.id,
        columns: new Map(), shapes: new WeakMap(), labels: [], labelIds: [], headerRows: 0, bodyRows: 0 };
      tables.set(fragment.id, table);
    }
    if (fragment.title) table.label = fragment.title;
    const firstHeader = fragment.role === "header" && table.headerRows === 0;
    if (firstHeader || !table.shapes.has(fragment.columnKeys)) includeColumns(table, fragment.columnKeys,
      firstHeader ? columnLabels(component) : fragment.columnKeys, firstHeader);
    if (fragment.role === "header") table.headerRows = Math.max(table.headerRows, component.grid.cells.length);
    else table.bodyRows = Math.max(table.bodyRows, fragment.rowIndex + component.grid.cells.length);
  }
  for (const table of tables.values()) table.labelIds = table.labels.map((text, index) => text ? `${prefix}-${table.id}-c${index}` : "");
  return tables;
}

function includeColumns(table: LogicalTable, keys: readonly string[], labels: readonly string[], isHeader: boolean): void {
  const identities = columnIdentities(keys);
  identities.forEach((key, index) => {
    const previous = table.columns.get(key);
    const slot = previous ?? table.labels.length;
    if (previous !== undefined && !isHeader) return;
    table.columns.set(key, slot);
    table.labels[slot] = labels[index] ?? keys[index] ?? "";
  });
  table.shapes.set(keys, identities.map(key => table.columns.get(key)!));
}

function attachGrid(root: HTMLElement, table: LogicalTable): MountedGrid {
  const element = root.ownerDocument.createElement("div"), labels = root.ownerDocument.createElement("div");
  // Semantic ownership reuses the rendered rows. The descriptions have no visible geometry.
  element.style.cssText = "all:unset;display:block;position:absolute;width:0;height:0;pointer-events:none";
  element.setAttribute("role", "grid");
  element.setAttribute("aria-label", table.label);
  element.setAttribute("aria-rowcount", String(table.headerRows + table.bodyRows));
  element.setAttribute("aria-colcount", String(table.labels.length));
  labels.hidden = true; labels.style.display = "none";
  table.labels.forEach((text, index) => {
    if (!text) return;
    const label = root.ownerDocument.createElement("span");
    label.id = table.labelIds[index]!; label.textContent = text; labels.append(label);
  });
  root.prepend(element, labels);
  return { element, labels };
}

function initializeFragment(table: HTMLTableElement, group: HTMLElement, id: string): void {
  group.id = id;
  group.setAttribute("role", "rowgroup");
  table.setAttribute("role", "presentation");
  table.removeAttribute("aria-rowcount"); table.removeAttribute("aria-colcount");
  for (const body of table.tBodies) body.setAttribute("role", "presentation");
}

function selectHeader(fragments: readonly MountedFragment[], page: number, active: Element | null, target?: FragmentAddress): MountedFragment | undefined {
  const headers = fragments.filter(item => item.isHeader && item.table.rows.length > 0);
  const preferred = target && headers.find(item => item.address.pageIndex === target.pageIndex && item.address.componentIndex === target.componentIndex);
  return preferred ?? headers.find(item => item.table === active)
    ?? headers.reduce<MountedFragment | undefined>((nearest, item) => !nearest || Math.abs(item.address.pageIndex - page) < Math.abs(nearest.address.pageIndex - page) ? item : nearest, undefined);
}

/** One semantic grid per logical table. The layout remains free to window pages and cells. */
export function usePreviewGridSemantics(host: { root: Ref<HTMLElement | null>; plan: Ref<RenderPlan | null>; currentPage(): number }) {
  const prefix = `mrp-grid-${++nextPreviewGrid}`;
  const mounted = new Map<HTMLTableElement, MountedFragment>();
  const grids = new Map<LogicalTable, MountedGrid>();
  const seenRows = new WeakMap<HTMLTableRowElement, MountedFragment>();
  let index: Map<string, LogicalTable> | undefined, scheduled = false, disposed = false;
  let generation = 0;

  function register(table: HTMLTableElement, address: FragmentAddress, component: PlanComponent | undefined): MountedFragment | undefined {
    const old = mounted.get(table);
    if (old) {
      const hasRows = table.rows.length > 0;
      if (hasRows !== old.hasRows) { old.hasRows = hasRows; schedule(); }
      return old;
    }
    const plan = host.plan.value, entry = component?.table, group = table.parentElement;
    if (!entry || !plan || !group || table.closest("td")) return;
    const tableIndex = index ??= indexTables(plan, prefix);
    const logical = tableIndex.get(entry.id);
    if (!logical) return;
    const isHeader = entry.role === "header";
    const fragment = { table, group, address, logical, isHeader, rowStart: isHeader ? 0 : logical.headerRows + entry.rowIndex,
      columns: logical.shapes.get(entry.columnKeys) ?? [], hasRows: table.rows.length > 0 };
    initializeFragment(table, group, `${prefix}-g${address.pageIndex}-${address.componentIndex}`);
    mounted.set(table, fragment);
    schedule();
    return fragment;
  }
  function describeRow(row: HTMLTableRowElement, fragment: MountedFragment): void {
    if (seenRows.get(row) === fragment) return;
    seenRows.set(row, fragment);
    // In a column window, HTML rowIndex is local to the mounted subset.
    const index = Number(row.cells[0]?.dataset.mrRowIndex ?? row.rowIndex);
    attr(row, "aria-rowindex", String(fragment.rowStart + index + 1));
  }
  function descriptions(fragment: MountedFragment, position: number, span: number): string {
    const ids = fragment.logical.labelIds;
    if (span === 1) return ids[fragment.columns[position] ?? position] ?? "";
    const labels: string[] = [];
    for (let column = position; column < Math.min(position + span, fragment.columns.length); column++) {
      const label = ids[fragment.columns[column]!];
      if (label) labels.push(label);
    }
    return labels.join(" ");
  }
  function describeCell(cell: HTMLTableCellElement, fragment: MountedFragment, position: number): void {
    const column = fragment.columns[position] ?? position;
    attr(cell, "aria-colindex", String(column + 1));
    if (fragment.isHeader) return;
    const value = descriptions(fragment, position, cell.colSpan);
    if (value) attr(cell, "aria-describedby", value);
    else cell.removeAttribute("aria-describedby");
  }
  function mountedGroups(root: HTMLElement): FragmentGroups {
    const groups: FragmentGroups = new Map();
    for (const [table, item] of mounted) {
      if (!root.contains(table)) { mounted.delete(table); continue; }
      if (!item.hasRows) continue;
      let group = groups.get(item.logical);
      if (!group) { group = []; groups.set(item.logical, group); }
      group.push(item);
    }
    return groups;
  }
  function syncGroup(root: HTMLElement, table: LogicalTable, fragments: MountedFragment[], target?: FragmentAddress): void {
    const active = root.ownerDocument.activeElement?.closest("table") ?? null;
    const header = selectHeader(fragments, host.currentPage() - 1, active, target);
    const visible: MountedFragment[] = [];
    for (const item of fragments) {
      if (item.isHeader && item !== header) {
        if (item.table !== active) hideHeader(item);
        continue;
      }
      if (item.isHeader) showHeader(item);
      visible.push(item);
    }
    if (!visible.length) return;
    let grid = grids.get(table);
    if (!grid) { grid = attachGrid(root, table); grids.set(table, grid); }
    visible.sort((a, b) => a.rowStart - b.rowStart || Number(b.isHeader) - Number(a.isHeader));
    attr(grid.element, "aria-owns", visible.map(item => item.group.id).join(" "));
  }
  function hideHeader(fragment: MountedFragment): void {
    if (fragment.group.getAttribute("aria-hidden") === "true") return;
    attr(fragment.group, "aria-hidden", "true");
    for (const cell of fragment.table.querySelectorAll<HTMLElement>("td[tabindex='0']")) attr(cell, "tabindex", "-1");
  }
  function showHeader(fragment: MountedFragment): void {
    if (!fragment.group.hasAttribute("aria-hidden")) return;
    fragment.group.removeAttribute("aria-hidden");
    const selected = fragment.table.querySelector<HTMLElement>(".mrp-cell-focus");
    if (selected) attr(selected, "tabindex", "0");
  }
  function flush(target?: ReportCellAddress): void {
    const root = host.root.value;
    if (disposed || !root) return;
    const groups = mountedGroups(root);
    for (const [table, grid] of grids) {
      if (!groups.has(table)) { grid.element.remove(); grid.labels.remove(); grids.delete(table); }
    }
    for (const [table, fragments] of groups) syncGroup(root, table, fragments, target);
    if (target) schedule();
  }
  function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; flush(); });
  }
  function clear(): void {
    generation++;
    mounted.clear(); index = undefined;
    for (const grid of grids.values()) { grid.element.remove(); grid.labels.remove(); }
    grids.clear();
  }
  watch(host.root, clear, { flush: "sync" });
  watch(host.plan, (next, previous) => {
    if (!index || !next || !previous || !samePreviewGridStructure(previous, next)) clear();
  }, { flush: "sync" });
  onScopeDispose(() => { disposed = true; clear(); });
  return { register, describeCell, describeRow, schedule, flush, generation: () => generation };
}
