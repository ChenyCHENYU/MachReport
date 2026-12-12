import { onScopeDispose, ref, watch, type Ref } from "vue";
import { createPageViewportRenderer, renderPage, type PlanPage, type RenderPlan, type ReportCellAddress } from "@agile-team/mach-report";
import { resolveGridLayout, type GridLayout, type GridCellBox } from "../../render/grid-geometry";
import { frozenColumnBudget, frozenColumnCount } from "../../render/frozen-columns";
import { fittingHeaderHeight, frozenHeaderBudget, frozenHeaderHeight } from "../../render/frozen-headers";
import { patchPreviewGridText } from "../../render/preview-grid-delta";
import type { ReportInteractionOptions } from "../tools";

interface PageRenderingHost {
  plan: Ref<RenderPlan | null>;
  root: Ref<HTMLElement | null>;
  viewport?: Ref<HTMLElement | null>;
  windowing?(): boolean;
  frozen?(): ReportInteractionOptions;
  pages(): readonly { index: number }[];
  priority(): number;
  focusToken(): unknown;
  editorToken?(): unknown;
  query(): string;
  zoom(): number;
  loading(): string;
  clear(element: HTMLElement): void;
  highlight(element: HTMLElement, pageIndex: number): void;
  semanticGeneration?(): number;
  mounted(holder: HTMLElement): void;
  ready(): void;
  error(cause: unknown): void;
}
interface PageEntry { holder: HTMLElement; page: PlanPage; index: number }
type ViewportRenderer = ReturnType<typeof createPageViewportRenderer>;
type UpdateParameters = Parameters<ViewportRenderer["update"]>;
type ViewportUpdate = [view: UpdateParameters[0], retained: UpdateParameters[1], panes: NonNullable<UpdateParameters[2]>];
interface MountedPage { page: PlanPage; element: HTMLElement; query: string; viewport?: ViewportRenderer; request?: ViewportUpdate; windowed: boolean; semanticGeneration?: number; layouts?: Map<number, { layout: GridLayout; cells: Map<string, GridCellBox> }> }
interface ViewportMeasurement { bounds: DOMRect; pageBounds: DOMRect; scale: number; width: number; height: number }
const PX_PER_MM = 96 / 25.4;

function exceedsWindowThreshold(page: PlanPage): boolean {
  let cells = 0;
  for (const component of page.components) {
    if (!component.grid) continue;
    for (const row of component.grid.cells) {
      cells += row?.length ?? 0;
      if (cells > 1000) return true;
    }
  }
  return false;
}

function sameViewportUpdate(previous: ViewportUpdate | undefined, [view, retained, frozen]: ViewportUpdate): boolean {
  if (!previous) return false;
  const [oldView, oldRetained, oldFrozen] = previous;
  return oldView.leftMm === view.leftMm && oldView.topMm === view.topMm && oldView.widthMm === view.widthMm && oldView.heightMm === view.heightMm
    && oldRetained?.componentIndex === retained?.componentIndex && oldRetained?.rowIndex === retained?.rowIndex && oldRetained?.columnIndex === retained?.columnIndex
    && oldFrozen.frozenColumns === frozen.frozenColumns && oldFrozen.freezeHeaders === frozen.freezeHeaders
    && oldFrozen.maxHeaderHeightMm === frozen.maxHeaderHeightMm;
}

function frozenHeaderElement(element: HTMLElement | null, table: boolean): HTMLElement | null | undefined {
  if (!table) return element?.querySelector<HTMLElement>(".mrp-cell-header-frozen");
  const rail = element?.closest<HTMLElement>(".mrp-header-sticky");
  if (rail) return rail.classList.contains("mrp-header-with-context") ? rail : element;
}

/** Priority is synchronous for nextTick focus; all other new pages consume one animation frame. */
export function usePageRendering(host: PageRenderingHost) {
  const mounted = new WeakMap<HTMLElement, MountedPage>();
  const pageWindowing = new WeakMap<PlanPage, boolean>();
  const request = ref(0);
  let preferred: { plan: RenderPlan; index: number } | undefined;
  let generation = 0;
  let frame = 0;
  let disposed = false;
  let viewportFrame = 0;

  function cancel(): void {
    generation++;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }
  function active(entry: PageEntry, version: number, plan: RenderPlan, root: HTMLElement): boolean {
    return !disposed && version === generation && host.plan.value === plan && host.root.value === root
      && root.contains(entry.holder) && Number(entry.holder.dataset.page) === entry.index + 1;
  }
  function placeholder(entry: PageEntry): void {
    const { holder, page } = entry;
    mounted.delete(holder);
    holder.style.width = `${page.pageWidthMm * PX_PER_MM}px`;
    holder.style.height = `${page.pageHeightMm * PX_PER_MM}px`;
    holder.setAttribute("aria-busy", "true");
    const loading = holder.ownerDocument.createElement("div"); loading.className = "mrp-page-loading";
    const caption = holder.ownerDocument.createElement("span"); caption.textContent = host.loading();
    // The placeholder lives in report coordinates; keep its caption readable while fitting wide pages.
    caption.style.transform = `scale(${1 / Math.max(0.0001, host.zoom())})`;
    loading.append(caption); holder.replaceChildren(loading);
  }
  function cached(entry: PageEntry): boolean {
    const previous = mounted.get(entry.holder);
    if (!previous || previous.element.parentElement !== entry.holder) return false;
    const editing = !!previous.element.querySelector(".mrp-cell-editor-host");
    if (previous.windowed !== shouldWindow(entry.page) && !editing) return false;
    const patched = previous.page !== entry.page;
    if (patched) {
      if (editing || !patchPreviewGridText(previous.element, previous.page, entry.page)) return false;
      previous.page = entry.page;
    }
    const semanticGeneration = host.semanticGeneration?.();
    const semanticsInvalidated = semanticGeneration !== previous.semanticGeneration;
    previous.semanticGeneration = semanticGeneration;
    const updated = updateViewport(entry.holder, previous);
    const query = host.query(), changedQuery = previous.query !== query;
    if (!editing && (changedQuery || patched && query && !updated)) {
      if (changedQuery) host.clear(previous.element);
      host.highlight(previous.element, entry.index);
      previous.query = query;
    }
    if (!updated && (patched || semanticsInvalidated)) host.mounted(entry.holder);
    return true;
  }
  function paint(entry: PageEntry, version: number, plan: RenderPlan, root: HTMLElement): void {
    if (!active(entry, version, plan, root)) return;
    try {
      const windowed = shouldWindow(entry.page);
      const viewport = windowed ? createPageViewportRenderer(entry.page, 96, {}, entry.holder.ownerDocument) : undefined;
      const element = viewport?.element ?? renderPage(entry.page, 96, {}, entry.holder.ownerDocument);
      host.highlight(element, entry.index);
      if (!active(entry, version, plan, root)) return;
      entry.holder.replaceChildren(element);
      entry.holder.removeAttribute("aria-busy");
      const state = { page: entry.page, element, query: host.query(), viewport, windowed, semanticGeneration: host.semanticGeneration?.() };
      mounted.set(entry.holder, state);
      if (!updateViewport(entry.holder, state)) host.mounted(entry.holder);
      host.ready();
    } catch (cause) {
      if (!active(entry, version, plan, root)) return;
      entry.holder.removeAttribute("aria-busy");
      const notice = entry.holder.ownerDocument.createElement("div");
      notice.className = "mrp-page-render-error"; notice.setAttribute("role", "alert");
      notice.textContent = cause instanceof Error ? cause.message : String(cause);
      entry.holder.replaceChildren(notice);
      host.error(cause);
    }
  }
  function schedule(entries: PageEntry[], version: number, plan: RenderPlan, root: HTMLElement): void {
    if (!entries.length) return;
    frame = requestAnimationFrame(() => {
      // A cancelled callback may already be queued; it must not clear a newer generation's frame.
      if (version !== generation || disposed) return;
      frame = 0;
      const entry = entries.shift();
      if (entry) paint(entry, version, plan, root);
      if (version === generation && host.plan.value === plan && host.root.value === root) schedule(entries, version, plan, root);
    });
  }
  function refresh(): void {
    cancel();
    const plan = host.plan.value, root = host.root.value;
    if (disposed || !plan || !root) { preferred = undefined; return; }
    const version = generation;
    const priority = preferred?.plan === plan ? preferred.index : host.priority();
    preferred = undefined;
    const pending: PageEntry[] = [];
    root.querySelectorAll<HTMLElement>(".mrp-page-holder").forEach((holder) => {
      const index = Number(holder.dataset.page) - 1;
      const page = plan.pages[index];
      if (!page) return;
      const entry = { holder, page, index };
      if (!cached(entry)) { placeholder(entry); pending.push(entry); }
    });
    const index = pending.findIndex((entry) => entry.index === priority);
    const immediate = index < 0 ? undefined : pending.splice(index, 1)[0];
    if (immediate) paint(immediate, version, plan, root);
    host.ready();
    schedule(pending, version, plan, root);
  }
  function prioritize(index: number): void {
    if (disposed || !host.plan.value) return;
    preferred = { plan: host.plan.value, index }; request.value++;
  }
  watch([host.plan, host.root, host.pages, host.priority, host.focusToken, () => host.editorToken?.(), host.query, host.zoom, host.loading, () => host.windowing?.(), () => host.frozen?.(), request], refresh, { flush: "post", immediate: true });
  function shouldWindow(page: PlanPage): boolean {
    if (!host.viewport?.value?.clientWidth || host.windowing?.() === false || page.layout !== "wide") return false;
    const previous = pageWindowing.get(page);
    if (previous !== undefined) return previous;
    const windowed = exceedsWindowThreshold(page);
    pageWindowing.set(page, windowed);
    return windowed;
  }
  function updateViewport(holder: HTMLElement, state: MountedPage, measurement?: ViewportMeasurement): boolean {
    const viewport = host.viewport?.value;
    if (!viewport || !state.viewport) return false;
    const { bounds, pageBounds, scale, width, height } = measurement ?? {
      bounds: viewport.getBoundingClientRect(), pageBounds: holder.getBoundingClientRect(), scale: PX_PER_MM * host.zoom(),
      width: viewport.clientWidth, height: viewport.clientHeight
    };
    const focused = holder.querySelector(".mrp-cell-editor-host")?.closest<HTMLElement>("td[data-mr-row-index]") ?? holder.ownerDocument.activeElement?.closest<HTMLElement>("td[data-mr-row-index]");
    const owner = focused?.closest<HTMLElement>("[data-mr-component-index]");
    const retained = focused && owner && holder.contains(focused) ? { componentIndex: Number(owner.dataset.mrComponentIndex), rowIndex: Number(focused.dataset.mrRowIndex), columnIndex: Number(focused.dataset.mrColumnIndex) } : undefined;
    const frozen = host.frozen?.();
    const panes = { frozenColumns: frozen?.frozenColumns, freezeHeaders: frozen?.freezeHeaders,
      maxHeaderHeightMm: frozen?.freezeHeaders ? frozenHeaderBudget(height, scale) : undefined };
    const demand: ViewportUpdate = [{ leftMm: (bounds.left - pageBounds.left) / scale, topMm: (bounds.top - pageBounds.top) / scale,
      widthMm: width / scale, heightMm: height / scale }, retained, panes];
    if (sameViewportUpdate(state.request, demand)) return false;
    const updated = state.viewport.update(...demand);
    state.request = demand;
    if (updated) {
      host.highlight(state.element, Number(holder.dataset.page) - 1);
      host.mounted(holder);
      return true;
    }
    return false;
  }
  function refreshViewport(): void {
    if (disposed || viewportFrame) return;
    viewportFrame = requestAnimationFrame(() => {
      viewportFrame = 0;
      if (disposed) return;
      const viewport = host.viewport?.value;
      if (!viewport) return;
      const bounds = viewport.getBoundingClientRect(), scale = PX_PER_MM * host.zoom();
      // Reading client dimensions after painting the previous page forces synchronous layout.
      const width = viewport.clientWidth, height = viewport.clientHeight;
      const entries: Array<{ holder: HTMLElement; state: MountedPage; measurement: ViewportMeasurement }> = [];
      host.root.value?.querySelectorAll<HTMLElement>(".mrp-page-holder").forEach(holder => {
        const state = mounted.get(holder);
        if (state?.viewport) entries.push({ holder, state, measurement: { bounds, scale, width, height, pageBounds: holder.getBoundingClientRect() } });
      });
      for (const entry of entries) updateViewport(entry.holder, entry.state, entry.measurement);
    });
  }
  function headerInset(page: PlanPage, component: PlanPage["components"][number], layout: GridLayout, heightLimit: number): number {
    if (!heightLimit) return 0;
    if (!component.table) return fittingHeaderHeight(frozenHeaderHeight(component, layout), heightLimit);
    return page.components.reduce((height, item) => item.table?.id === component.table!.id
      ? Math.max(height, fittingHeaderHeight(frozenHeaderHeight(item), heightLimit)) : height, 0);
  }
  function columnBoundary(holder: HTMLElement, componentIndex: number, count: number, fallback: number, high: number): number {
    const element = holder.querySelector<HTMLElement>(`[data-mr-component-index="${componentIndex}"]`);
    let right = fallback;
    // At most twenty reads per explicit location. Respect a host's paper-margin placement too.
    for (let column = 0; column < count; column++) {
      const cell = element?.querySelector<HTMLElement>(`.mrp-cell-column-frozen[data-mr-column-index="${column}"]`);
      const edge = cell?.getBoundingClientRect().right;
      if (edge !== undefined && edge <= high) right = Math.max(right, edge);
    }
    return right;
  }
  function headerBoundary(holder: HTMLElement, page: PlanPage, component: PlanPage["components"][number], fallback: number, high: number): number {
    if (!host.frozen?.().freezeHeaders) return fallback;
    let bottom = fallback;
    page.components.forEach((item, index) => {
      if (component.table ? item.table?.id !== component.table.id || item.table.role !== "header" : item !== component) return;
      const element = holder.querySelector<HTMLElement>(`[data-mr-component-index="${index}"]`);
      const header = frozenHeaderElement(element, !!item.table);
      const edge = header?.getBoundingClientRect().bottom;
      if (edge !== undefined && edge <= high) bottom = Math.max(bottom, edge);
    });
    return bottom;
  }
  function scrollCell(viewport: HTMLElement, holder: HTMLElement, page: PlanPage, component: PlanPage["components"][number], layout: GridLayout, box: GridCellBox): void {
    const bounds = viewport.getBoundingClientRect(), origin = holder.getBoundingClientRect(), scale = PX_PER_MM * host.zoom();
    const left = origin.left + (component.leftMm + box.xMm) * scale, top = origin.top + (component.topMm + box.yMm) * scale;
    const frozen = host.frozen?.(), viewportWidthMm = viewport.clientWidth / scale;
    const count = component.style?.rotateDeg ? 0 : frozenColumnCount(layout.columns, frozen?.frozenColumns, viewportWidthMm);
    const lastColumn = layout.columns[count - 1];
    const inset = lastColumn ? (lastColumn.pos + lastColumn.size) * scale : 0;
    const pinnedColumn = box.ci < count && box.xMm + box.widthMm <= frozenColumnBudget(layout.columns, viewportWidthMm);
    if (!pinnedColumn) viewport.scrollLeft += scrollDelta(left, left + box.widthMm * scale, columnBoundary(holder, page.components.indexOf(component), count, bounds.left + inset, bounds.left + viewport.clientWidth), bounds.left + viewport.clientWidth);
    const heightLimit = frozen?.freezeHeaders ? frozenHeaderBudget(viewport.clientHeight, scale) : 0;
    const pinnedHeader = fittingHeaderHeight(frozenHeaderHeight(component, layout), heightLimit) && (component.table || box.ri === 0);
    if (!pinnedHeader) viewport.scrollTop += scrollDelta(top, top + box.heightMm * scale, headerBoundary(holder, page, component, bounds.top + headerInset(page, component, layout, heightLimit) * scale, bounds.top + viewport.clientHeight), bounds.top + viewport.clientHeight);
  }
  function reveal(address: ReportCellAddress): boolean {
    const viewport = host.viewport?.value, page = host.plan.value?.pages[address.pageIndex];
    const holder = host.root.value?.querySelector<HTMLElement>(`[data-page="${address.pageIndex + 1}"]`);
    const component = page?.components[address.componentIndex];
    if (!viewport?.clientWidth || !viewport.clientHeight || !holder || !component?.grid) return false;
    const state = mounted.get(holder);
    if (!state) return false;
    const layouts: NonNullable<MountedPage["layouts"]> = state.layouts ??= new Map();
    let geometry = layouts.get(address.componentIndex);
    if (!geometry) {
      const layout = resolveGridLayout(component.grid, component.widthMm, component.heightMm);
      geometry = { layout, cells: new Map(layout.cells.map(cell => [`${cell.ri}:${cell.ci}`, cell])) };
      layouts.set(address.componentIndex, geometry);
    }
    const box = geometry.cells.get(`${address.rowIndex}:${address.columnIndex}`);
    if (!box) return false;
    const previousLeft = viewport.scrollLeft;
    scrollCell(viewport, holder, page!, component, geometry.layout, box);
    // The first horizontal movement can move identity columns from the paper margin onto the viewport edge.
    if (previousLeft !== viewport.scrollLeft && host.frozen?.().frozenColumns) {
      scrollCell(viewport, holder, page!, component, geometry.layout, box);
    }
    updateViewport(holder, state);
    return true;
  }
  function scrollDelta(start: number, end: number, low: number, high: number): number {
    if (start < low + 8) return start - low - 8;
    return end > high - 8 ? Math.min(start - low - 8, end - high + 8) : 0;
  }
  function revealHighlight(pageIndex: number, mark: HTMLElement): boolean {
    const viewport = host.viewport?.value, page = host.plan.value?.pages[pageIndex];
    const holder = host.root.value?.querySelector<HTMLElement>(`[data-page="${pageIndex + 1}"]`);
    if (!viewport?.clientWidth || !viewport.clientHeight || !page || !holder?.contains(mark)) return false;
    const bounds = viewport.getBoundingClientRect(), target = mark.getBoundingClientRect();
    let top = bounds.top;
    if (host.frozen?.().freezeHeaders) page.components.forEach((component, index) => {
      if (!component.grid || component.table && component.table.role !== "header") return;
      const element = holder.querySelector<HTMLElement>(`[data-mr-component-index="${index}"]`);
      const header = frozenHeaderElement(element, !!component.table);
      if (header?.contains(mark)) return;
      const rect = header?.getBoundingClientRect(), band = component.table ? rect : element?.getBoundingClientRect();
      if (rect && band && rect.top <= bounds.top + 1 && rect.bottom <= bounds.bottom && band.left < target.right && band.right > target.left) top = Math.max(top, rect.bottom);
    });
    viewport.scrollLeft += scrollDelta(target.left, target.right, bounds.left, bounds.left + viewport.clientWidth);
    viewport.scrollTop += scrollDelta(target.top, target.bottom, top, bounds.top + viewport.clientHeight);
    return true;
  }
  onScopeDispose(() => { disposed = true; preferred = undefined; cancel(); if (viewportFrame) cancelAnimationFrame(viewportFrame); });
  return { prioritize, cancel, refreshViewport, reveal, revealHighlight };
}
