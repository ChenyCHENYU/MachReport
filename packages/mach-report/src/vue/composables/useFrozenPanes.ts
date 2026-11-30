import { onScopeDispose, type Ref } from "vue";
import type { PlanComponent, PlanPage, RenderPlan } from "@agile-team/mach-report";
import type { ReportInteractionOptions } from "../tools";
import { resolveGridLayout } from "../../render/grid-geometry";
import { frozenColumnBudget, frozenColumnCount } from "../../render/frozen-columns";
import { fittingHeaderHeight, frozenHeaderBudget, frozenHeaderHeight } from "../../render/frozen-headers";
import { previewGridTextPatched, samePreviewPageStructure } from "../../render/preview-grid-delta";
import { freezeTableHeaders } from "./frozen-header-rail";

interface FrozenHost { root: Ref<HTMLElement | null>; viewport: Ref<HTMLElement | null>; plan: Ref<RenderPlan | null>; zoom: Ref<number>; options(): ReportInteractionOptions }
interface CellStyle { cell: HTMLElement; css: string }
interface FrozenComponent { element: HTMLElement; component: PlanComponent; zIndex: string; selector: string; cells: Map<HTMLElement, CellStyle>; layout: ReturnType<typeof resolveGridLayout>; count: number; columnBudget: number; headerHeightMm: number; table?: HTMLElement; tableCss?: string }
interface FrozenConfig { requested?: number; viewportWidthMm: number; headers: boolean; heightLimit: number; includeContext: boolean; leftInset: number; topInset: number }
interface FrozenPage { holder: HTMLElement; content: HTMLElement; plan: PlanPage; overflow: string; components: FrozenComponent[]; restoreHeaders: Array<() => void>; heightLimit: number; thresholds: number[] }
const PX_PER_MM = 96 / 25.4;

/** Preview-only decoration: preserve real cells, editing addresses and original output geometry. */
export function useFrozenPanes(host: FrozenHost) {
  let frame = 0, root: HTMLElement | null = null, plan: RenderPlan | null = null, key = "";
  let pages: FrozenPage[] = [];
  const dirty = new WeakSet<HTMLElement>();
  let prepared: FrozenConfig = { viewportWidthMm: 0, headers: false, heightLimit: 0, includeContext: false, leftInset: 0, topInset: 0 };
  function restore(page: FrozenPage): void {
    page.content.style.overflow = page.overflow;
    for (const restoreHeader of page.restoreHeaders) restoreHeader();
    for (const item of page.components) {
      item.element.style.zIndex = item.zIndex;
      for (const saved of item.cells.values()) {
        saved.cell.style.cssText = saved.css;
        saved.cell.classList.remove("mrp-cell-frozen", "mrp-cell-column-frozen", "mrp-cell-header-frozen");
      }
      if (item.table) item.table.style.cssText = item.tableCss!;
    }
  }
  function prepareComponent(element: HTMLElement, component: PlanComponent, config: FrozenConfig, thresholds: number[]): FrozenComponent | undefined {
    const layout = resolveGridLayout(component.grid!, component.widthMm, component.heightMm);
    const count = frozenColumnCount(layout.columns, config.requested, config.viewportWidthMm);
    const header = config.headers ? frozenHeaderHeight(component, layout) : 0;
    if (header && !component.table) thresholds.push(header);
    const headerHeightMm = fittingHeaderHeight(header, config.heightLimit);
    if (!count && (!headerHeightMm || component.table)) return;
    const selectors = Array.from({ length: count }, (_, column) => `td[data-mr-column-index="${column}"]`);
    if (headerHeightMm && !component.table) selectors.push('td[data-mr-row-index="0"]');
    const item: FrozenComponent = { element, component, zIndex: element.style.zIndex, selector: selectors.join(","), cells: new Map(),
      layout, count, columnBudget: frozenColumnBudget(layout.columns, config.viewportWidthMm), headerHeightMm };
    if (!(headerHeightMm && component.table?.role === "header")) element.style.zIndex = "var(--mrp-layer-grid-component)";
    const table = element.querySelector<HTMLElement>("table");
    if (table) {
      item.table = table; item.tableCss = table.style.cssText;
      table.style.display = "grid";
      table.style.gridTemplateColumns = layout.columns.map(column => `${column.size * PX_PER_MM}px`).join(" ");
      table.style.gridTemplateRows = layout.rows.map(row => `${row.size * PX_PER_MM}px`).join(" ");
    }
    decorateCells(item, config);
    return item;
  }
  function pinCell(cell: HTMLTableCellElement, item: FrozenComponent, config: FrozenConfig): void {
    const { component, layout } = item;
    const ci = Number(cell.dataset.mrColumnIndex), ri = Number(cell.dataset.mrRowIndex);
    const end = layout.columns[Math.min(ci + cell.colSpan, layout.columns.length) - 1];
    const column = ci < item.count && !!end && end.pos + end.size <= item.columnBudget;
    const row = item.headerHeightMm > 0 && !component.table && ri === 0;
    if (!column && !row) return;
    item.cells.set(cell, { cell, css: cell.style.cssText });
    cell.style.position = "sticky";
    cell.style.left = column ? `${(layout.columns[ci]?.pos ?? 0) * PX_PER_MM - config.leftInset}px` : "auto";
    cell.style.top = row ? `${-config.topInset}px` : "auto";
    cell.style.gridColumn = `${ci + 1} / span ${cell.colSpan}`;
    cell.style.gridRow = `${ri + 1} / span ${cell.rowSpan}`;
    if (row) {
      // Every cell in the heading clears the bottom together, including first-row merged anchors.
      cell.style.alignSelf = "start";
      cell.style.marginBottom = `${Math.max(0, item.headerHeightMm * PX_PER_MM - parseFloat(cell.style.height))}px`;
    }
    const header = item.headerHeightMm > 0 && component.table?.role === "header";
    const layer = row || header ? column ? "corner" : "header" : "column";
    cell.style.zIndex = `var(--mrp-layer-${layer})`;
    cell.style.setProperty("--mrp-cell-focus-layer", `var(--mrp-layer-${layer}-focus)`);
    cell.style.setProperty("--mrp-frozen-fill", cell.style.backgroundColor || "transparent");
    cell.classList.add("mrp-cell-frozen");
    if (column) cell.classList.add("mrp-cell-column-frozen");
    if (row) cell.classList.add("mrp-cell-header-frozen");
  }
  function decorateCells(item: FrozenComponent, config: FrozenConfig): void {
    const { element } = item;
    for (const cell of item.cells.keys()) if (!element.contains(cell)) item.cells.delete(cell);
    element.querySelectorAll<HTMLTableCellElement>(item.selector).forEach(cell => {
      if (!item.cells.has(cell)) pinCell(cell, item, config);
    });
  }
  function preparePage(holder: HTMLElement, current: RenderPlan, config: FrozenConfig): FrozenPage | undefined {
    const { requested, headers, heightLimit, includeContext, topInset } = config;
    const index = Number(holder.dataset.page) - 1, page = current.pages[index], content = holder.firstElementChild;
    if (!page || !(content instanceof HTMLElement)) return;
    const overflow = content.style.overflow;
    // clip preserves page paint bounds without creating an intermediate scroll container.
    content.style.overflow = "clip";
    const elements = new Map<number, HTMLElement>();
    const components: FrozenComponent[] = [], thresholds: number[] = [];
    holder.querySelectorAll<HTMLElement>("[data-mr-component-index]").forEach(element => {
      const index = Number(element.dataset.mrComponentIndex), component = page.components[index];
      if (!component) return;
      elements.set(index, element);
      // Rotated grids have a different coordinate system; keep their declared geometry intact.
      if (component.grid && !component.style?.rotateDeg && (requested || headers && !component.table)) {
        const item = prepareComponent(element, component, config, thresholds);
        if (item) components.push(item);
      }
    });
    const restoreHeaders = headers ? freezeTableHeaders(page, elements, heightLimit, includeContext, topInset, thresholds) : [];
    return { holder, content, plan: page, overflow, components, restoreHeaders, heightLimit, thresholds };
  }
  function synchronize(currentRoot: HTMLElement, current: RenderPlan, config: FrozenConfig): void {
    const { requested, viewportWidthMm, headers, includeContext, leftInset, topInset } = config;
    const nextKey = `${requested}:${viewportWidthMm}:${headers}:${includeContext}:${leftInset}:${topInset}`;
    const focused = root === currentRoot && plan === current ? currentRoot.ownerDocument.activeElement : undefined;
    if (root !== currentRoot || key !== nextKey) { pages.forEach(restore); pages = []; }
    root = currentRoot; plan = current; key = nextKey;
    if (headers || requested) synchronizePages(currentRoot, current, config);
    if (focused instanceof HTMLElement && currentRoot.contains(focused) && currentRoot.ownerDocument.activeElement !== focused) {
      focused.focus({ preventScroll: true });
    }
  }
  function synchronizePages(currentRoot: HTMLElement, current: RenderPlan, config: FrozenConfig): void {
    const previous = new Map(pages.map(page => [page.holder, page]));
    pages = [];
    currentRoot.querySelectorAll<HTMLElement>(".mrp-page-holder").forEach(holder => {
      let page = previous.get(holder); previous.delete(holder);
      const nextPlan = current.pages[Number(holder.dataset.page) - 1];
      if (page && !reuseFrozenPage(page, nextPlan, config.heightLimit)) { restore(page); page = undefined; }
      if (page && dirty.has(holder)) {
        for (const item of page.components) decorateCells(item, config);
      }
      dirty.delete(holder);
      page ??= preparePage(holder, current, config);
      if (page) pages.push(page);
    });
    previous.forEach(restore);
  }
  function reuseFrozenPage(page: FrozenPage, next: PlanPage | undefined, heightLimit: number): boolean {
    if (page.content !== page.holder.firstElementChild || !next) return false;
    if (page.heightLimit !== heightLimit && page.thresholds.some(height => (height <= page.heightLimit) !== (height <= heightLimit))) return false;
    if (page.plan !== next && !previewGridTextPatched(page.content, next) && !samePreviewPageStructure(page.plan, next)) return false;
    // An adjacent page can notify synchronously before this page applies its text delta.
    // Hold the original geometry until the renderer either updates the text or replaces the page element.
    page.plan = next;
    return true;
  }
  function refresh(): void {
    const viewport = host.viewport.value, currentRoot = host.root.value, current = host.plan.value;
    if (!viewport || !currentRoot || !current) { pages.forEach(restore); pages = []; return; }
    const options = host.options(), requested = options.frozenColumns;
    const scale = host.zoom.value || 1;
    const headers = !!options.freezeHeaders;
    const heightLimit = headers ? frozenHeaderBudget(viewport.clientHeight, PX_PER_MM * scale) : 0;
    const style = requested || headers ? getComputedStyle(viewport) : undefined;
    const leftInset = requested && style ? (parseFloat(style.paddingLeft) || 0) / scale : 0;
    const topInset = headers && style ? (parseFloat(style.paddingTop) || 0) / scale : 0;
    const viewportWidthMm = requested ? viewport.clientWidth / (PX_PER_MM * scale) : 0;
    prepared = { requested, viewportWidthMm, headers, heightLimit, includeContext: !!options.freezeHeaderContext, leftInset, topInset };
    synchronize(currentRoot, current, prepared);
  }
  function schedule(): void {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; refresh(); });
  }
  function mounted(holder: HTMLElement): void {
    if (root !== host.root.value || plan !== host.plan.value || !plan) { dirty.add(holder); refresh(); return; }
    if (!prepared.requested && !prepared.headers) return;
    const page = pages.find(page => page.holder === holder);
    // Decorate newly created real cells before paint, without measuring layout after each page write.
    if (page && page.content === holder.firstElementChild) {
      for (const item of page.components) decorateCells(item, prepared);
      return;
    }
    if (page) { restore(page); pages = pages.filter(item => item !== page); }
    const next = preparePage(holder, plan, prepared);
    if (next) pages.push(next);
    schedule();
  }
  onScopeDispose(() => { if (frame) cancelAnimationFrame(frame); pages.forEach(restore); pages = []; });
  return { refresh, schedule, mounted };
}
