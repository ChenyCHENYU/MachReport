import { onScopeDispose, type Ref } from "vue";
import type { PlanComponent, RenderPlan } from "@agile-team/mach-report";
import type { ReportInteractionOptions } from "../tools";
import { resolveGridLayout } from "../../render/grid-geometry";
import { freezeTableHeaders } from "./frozen-header-rail";

interface FrozenHost { root: Ref<HTMLElement | null>; viewport: Ref<HTMLElement | null>; plan: Ref<RenderPlan | null>; zoom: Ref<number>; options(): ReportInteractionOptions }
interface CellStyle { cell: HTMLElement; css: string }
interface FrozenComponent { element: HTMLElement; component: PlanComponent; zIndex: string; selector: string; cells: Map<HTMLElement, CellStyle>; layout: ReturnType<typeof resolveGridLayout>; headerHeightMm: number; table?: HTMLElement; tableCss?: string }
interface FrozenConfig { count: number; headers: boolean; contextHeight: number; leftInset: number; topInset: number }
interface FrozenPage { holder: HTMLElement; content: HTMLElement; overflow: string; index: number; components: FrozenComponent[]; restoreHeaders: Array<() => void>; standalone: FrozenComponent[] }
const PX_PER_MM = 96 / 25.4;
const MAX_CONTEXT_HEIGHT_MM = 32;
const MIN_BODY_SPACE_PX = 64;

/** Preview-only decoration: preserve real cells, editing addresses and original output geometry. */
export function useFrozenPanes(host: FrozenHost) {
  let frame = 0, root: HTMLElement | null = null, plan: RenderPlan | null = null, key = "";
  let pages: FrozenPage[] = [];
  const dirty = new WeakSet<HTMLElement>();
  let prepared: FrozenConfig = { count: 0, headers: false, contextHeight: 0, leftInset: 0, topInset: 0 };
  function restore(page: FrozenPage): void {
    page.content.style.overflow = page.overflow;
    for (const restoreHeader of page.restoreHeaders) restoreHeader();
    for (const item of page.components) {
      item.element.style.zIndex = item.zIndex;
      item.element.style.removeProperty("--mrp-freeze-y");
      for (const saved of item.cells.values()) {
        saved.cell.style.cssText = saved.css;
        saved.cell.classList.remove("mrp-cell-frozen");
      }
      if (item.table) item.table.style.cssText = item.tableCss!;
    }
  }
  function prepareComponent(element: HTMLElement, component: PlanComponent, count: number, headers: boolean, inset: number): FrozenComponent {
    const layout = resolveGridLayout(component.grid!, component.widthMm, component.heightMm);
    const selectors = Array.from({ length: count }, (_, column) => `td[data-mr-column-index="${column}"]`);
    if (headers && !component.table) selectors.push('td[data-mr-row-index="0"]');
    // A standalone grid freezes its first row, not the whole grid. Cache the rendered
    // band once, including merged anchors that extend through more than one row.
    const headerHeightMm = component.table ? component.heightMm : layout.cells.reduce((height, cell) => cell.ri === 0 ? Math.max(height, cell.heightMm) : height, layout.rows[0]?.size ?? 0);
    const item: FrozenComponent = { element, component, zIndex: element.style.zIndex, selector: selectors.join(","), cells: new Map(), layout, headerHeightMm };
    const header = headers && component.table?.role === "header";
    if (!header && count) element.style.zIndex = "var(--mrp-layer-grid-component)";
    const table = element.querySelector<HTMLElement>("table");
    if (count && table) {
      item.table = table; item.tableCss = table.style.cssText;
      table.style.display = "grid";
      table.style.gridTemplateColumns = layout.columns.map(column => `${column.size * PX_PER_MM}px`).join(" ");
      table.style.gridTemplateRows = layout.rows.map(row => `${row.size * PX_PER_MM}px`).join(" ");
    }
    decorateCells(item, count, headers, inset);
    return item;
  }
  function decorateCells(item: FrozenComponent, count: number, headers: boolean, inset: number): void {
    const { element, component, layout } = item;
    const header = headers && component.table?.role === "header";
    for (const cell of item.cells.keys()) if (!element.contains(cell)) item.cells.delete(cell);
    if (!item.selector) return;
    element.querySelectorAll<HTMLElement>(item.selector).forEach(cell => {
      if (item.cells.has(cell)) return;
      const column = Number(cell.dataset.mrColumnIndex) < count;
      const row = headers && !component.table && Number(cell.dataset.mrRowIndex) === 0;
      if (!column && !row) return;
      item.cells.set(cell, { cell, css: cell.style.cssText });
      if (column) {
        const ci = Number(cell.dataset.mrColumnIndex), ri = Number(cell.dataset.mrRowIndex);
        // Native sticky participates in the compositor's scroll, without JS reverse translation.
        cell.style.position = "sticky";
        cell.style.left = `${(layout.columns[ci]?.pos ?? 0) * PX_PER_MM - inset}px`;
        cell.style.top = "auto";
        cell.style.gridColumn = `${ci + 1} / span ${cell.getAttribute("colspan") || 1}`;
        cell.style.gridRow = `${ri + 1} / span ${cell.getAttribute("rowspan") || 1}`;
      }
      if (row) cell.style.transform = "translate3d(0,var(--mrp-freeze-y,0px),0)";
      const layer = row || header ? column ? "corner" : "header" : "column";
      cell.style.zIndex = `var(--mrp-layer-${layer})`;
      cell.style.setProperty("--mrp-cell-focus-layer", `var(--mrp-layer-${layer}-focus)`);
      cell.style.setProperty("--mrp-frozen-fill", cell.style.backgroundColor || "transparent");
      cell.classList.add("mrp-cell-frozen");
    });
  }
  function preparePage(holder: HTMLElement, current: RenderPlan, config: FrozenConfig): FrozenPage | undefined {
    const { count, headers, contextHeight, leftInset, topInset } = config;
    const index = Number(holder.dataset.page) - 1, page = current.pages[index], content = holder.firstElementChild;
    if (!page || !(content instanceof HTMLElement)) return;
    const overflow = content.style.overflow;
    // clip preserves page paint bounds without creating an intermediate scroll container.
    content.style.overflow = "clip";
    const elements = new Map<number, HTMLElement>();
    const components: FrozenComponent[] = [];
    holder.querySelectorAll<HTMLElement>("[data-mr-component-index]").forEach(element => {
      const index = Number(element.dataset.mrComponentIndex), component = page.components[index];
      if (!component) return;
      elements.set(index, element);
      // Rotated grids have a different coordinate system; keep their declared geometry intact.
      if (component.grid && !component.style?.rotateDeg && (count || headers && !component.table)) {
        components.push(prepareComponent(element, component, count, headers, leftInset));
      }
    });
    const restoreHeaders = headers ? freezeTableHeaders(page, elements, contextHeight, topInset) : [];
    const standalone = headers ? components.filter(item => !item.component.table) : [];
    return { holder, content, overflow, index, components, restoreHeaders, standalone };
  }
  function synchronize(currentRoot: HTMLElement, current: RenderPlan, config: FrozenConfig): void {
    const { count, headers, contextHeight, leftInset, topInset } = config;
    const nextKey = `${count}:${headers}:${contextHeight}:${leftInset}:${topInset}`;
    const focused = key !== nextKey && root === currentRoot && plan === current ? currentRoot.ownerDocument.activeElement : undefined;
    if (root !== currentRoot || plan !== current || key !== nextKey) {
      pages.forEach(restore); pages = []; root = currentRoot; plan = current; key = nextKey;
    }
    if (headers || count) synchronizePages(currentRoot, current, config);
    if (focused instanceof HTMLElement && currentRoot.contains(focused) && currentRoot.ownerDocument.activeElement !== focused) {
      focused.focus({ preventScroll: true });
    }
  }
  function synchronizePages(currentRoot: HTMLElement, current: RenderPlan, config: FrozenConfig): void {
    const { count, headers, leftInset } = config;
    const previous = new Map(pages.map(page => [page.holder, page]));
    pages = [];
    currentRoot.querySelectorAll<HTMLElement>(".mrp-page-holder").forEach(holder => {
      let page = previous.get(holder); previous.delete(holder);
      if (page && page.content !== holder.firstElementChild) { restore(page); page = undefined; }
      if (page && dirty.has(holder)) {
        for (const item of page.components) decorateCells(item, count, headers, leftInset);
      }
      dirty.delete(holder);
      page ??= preparePage(holder, current, config);
      if (page) pages.push(page);
    });
    previous.forEach(restore);
  }
  function refresh(): void {
    const viewport = host.viewport.value, currentRoot = host.root.value, current = host.plan.value;
    if (!viewport || !currentRoot || !current) { pages.forEach(restore); pages = []; return; }
    const options = host.options(), count = Math.max(0, Math.min(20, Math.floor(options.frozenColumns ?? 0))) || 0;
    const headers = !!options.freezeHeaders;
    const scale = host.zoom.value || 1;
    const style = count || headers ? getComputedStyle(viewport) : undefined;
    const leftInset = count && style ? (parseFloat(style.paddingLeft) || 0) / scale : 0;
    const topInset = headers && style ? (parseFloat(style.paddingTop) || 0) / scale : 0;
    // Keep room for the scrolling rows in short containers and at high zoom.
    const contextHeight = headers && options.freezeHeaderContext
      ? Math.min(MAX_CONTEXT_HEIGHT_MM, Math.max(0, (viewport.clientHeight - MIN_BODY_SPACE_PX) / (PX_PER_MM * scale))) : 0;
    prepared = { count, headers, contextHeight, leftInset, topInset };
    synchronize(currentRoot, current, prepared);
    scroll();
  }
  function scroll(): void {
    const viewport = host.viewport.value, current = host.plan.value;
    if (!viewport || current !== plan || !current || !pages.some(page => page.standalone.length)) return;
    const scale = host.zoom.value || 1, bounds = viewport.getBoundingClientRect();
    // Standalone grids keep their first-row fallback. List headers scroll natively without reads or writes.
    const positions = pages.filter(page => page.standalone.length).map(page => ({ page, bounds: page.holder.getBoundingClientRect() }));
    for (const position of positions) {
      const { page, bounds: pageBounds } = position;

      for (const item of page.standalone) {
        const top = item.component.topMm * PX_PER_MM, height = item.headerHeightMm * PX_PER_MM;
        const pageBottom = current.pages[page.index]!.pageHeightMm;
        const bottom = Math.min(pageBottom, item.component.topMm + item.component.heightMm);
        const end = bottom * PX_PER_MM - top - height;
        const dy = Math.max(0, Math.min((bounds.top - pageBounds.top) / scale - top, end));
        item.element.style.setProperty("--mrp-freeze-y", `${dy}px`);
      }
    }
  }
  function schedule(): void {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; refresh(); });
  }
  function mounted(holder: HTMLElement): void {
    if (root !== host.root.value || plan !== host.plan.value || !plan) { dirty.add(holder); refresh(); return; }
    const { count, headers, leftInset } = prepared;
    if (!count && !headers) return;
    const page = pages.find(page => page.holder === holder);
    // Decorate newly created real cells before paint, without measuring layout after each page write.
    if (page && page.content === holder.firstElementChild) {
      for (const item of page.components) decorateCells(item, count, headers, leftInset);
      return;
    }
    if (page) { restore(page); pages = pages.filter(item => item !== page); }
    const next = preparePage(holder, plan, prepared);
    if (next) pages.push(next);
    schedule();
  }
  onScopeDispose(() => { if (frame) cancelAnimationFrame(frame); pages.forEach(restore); pages = []; });
  return { refresh, scroll, schedule, mounted };
}
