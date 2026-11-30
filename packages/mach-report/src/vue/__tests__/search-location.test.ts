// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import { effectScope, nextTick, shallowRef } from "vue";
import type { RenderPlan, ReportCellAddress } from "../../index";
import ReportPreview from "../ReportPreview.vue";
import { useMachReport, type MachReportController } from "../controller";
import type { ReportLocateEvent, ReportSearchSnapshot } from "../search";
import { useSearchLocation } from "../composables/useSearchLocation";
import { useReportSearch } from "../composables/useReportSearch";
import { clearHighlights, highlightTextNodes } from "../composables/useHighlight";
import { useCellSelection } from "../composables/useCellSelection";
import { usePageRendering } from "../composables/usePageRendering";
import { renderPage } from "../../render/dom";

const wrappers = new Set<VueWrapper>();
const scopes = new Set<ReturnType<typeof effectScope>>();
afterEach(() => {
  wrappers.forEach(wrapper => wrapper.unmount()); wrappers.clear();
  scopes.forEach(scope => scope.stop()); scopes.clear();
  document.body.replaceChildren(); localStorage.clear(); vi.restoreAllMocks(); vi.useRealTimers();
});
function source(): RenderPlan {
  return { schemaVersion: "search-location", pages: [{ layout: "wide", pageWidthMm: 400, pageHeightMm: 100, components: [
    { kind: "rect", leftMm: 10, topMm: 10, widthMm: 100, heightMm: 20, grid: { colWidthsMm: [50, 50], cells: [[
      { text: "needle needle", source: { datasetId: "detail", rowKey: "one", field: "code" } }, { text: "plain" }
    ]] } },
    { kind: "text", leftMm: 150, topMm: 10, widthMm: 80, heightMm: 8, text: "needle" }
  ] }] };
}
async function fixture() {
  const observed: Array<{ event: ReportLocateEvent; markers: number; current?: string }> = [];
  const wrapper = mount(ReportPreview, { attachTo: document.body, props: {
    reportId: "location", fetcher: async () => source(), showExport: false, showPrint: false, showPdfWindow: false,
    onLocateComplete: (event: ReportLocateEvent) => observed.push({ event, markers: wrapper.findAll(".mrp-hit-current").length, current: wrapper.find(".mrp-hit-current").exists() ? wrapper.find(".mrp-hit-current").text() : undefined })
  } });
  wrappers.add(wrapper);
  await vi.waitFor(() => expect(wrapper.find("td").exists()).toBe(true));
  const handle = useMachReport(); handle.ref(wrapper.vm);
  await wrapper.find('button[aria-label="内容搜索"]').trigger("click");
  const input = wrapper.find("input.mrp-search-input");
  return { wrapper, handle, observed, input };
}
const address = (columnIndex = 0): ReportCellAddress => ({ pageIndex: 0, componentIndex: 0, rowIndex: 0, columnIndex });

describe("current search address and completed location", () => {
  it("reveals non-grid highlights below a pinned header and respects the disabled freeze option", () => {
    const original = source();
    original.pages[0]!.components[0]!.table = { id: "detail", role: "header", rowIndex: -1, columnKeys: ["code", "value"] };
    const root = document.createElement("div"), holder = document.createElement("div");
    holder.dataset.page = "1"; holder.className = "mrp-page-holder"; root.append(holder); document.body.append(root);
    Object.defineProperties(root, { clientWidth: { value: 800 }, clientHeight: { value: 500 } });
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 500));
    const scope = effectScope(); scopes.add(scope); let freezeHeaders = true;
    const renderer = scope.run(() => usePageRendering({ plan: shallowRef(original), root: shallowRef(root), viewport: shallowRef(root),
      pages: () => [{ index: 0 }], priority: () => 0, focusToken: () => 0, query: () => "needle", zoom: () => 1, loading: () => "loading",
      frozen: () => ({ freezeHeaders }), clear: clearHighlights, highlight: element => { highlightTextNodes(element, "needle"); }, mounted() {}, ready() {}, error: cause => { throw cause; }
    }))!;
    const header = holder.querySelector<HTMLElement>('[data-mr-component-index="0"]')!;
    const target = holder.querySelector<HTMLElement>('[data-mr-component-index="1"] mark')!;
    const sticky = document.createElement("div"); sticky.className = "mrp-header-sticky";
    header.before(sticky); sticky.append(header);
    vi.spyOn(header, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 40));
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(200, 10, 70, 18));
    root.scrollTop = 200;
    expect(renderer.revealHighlight(0, target)).toBe(true); expect(root.scrollTop).toBe(162);
    freezeHeaders = false; root.scrollTop = 200;
    expect(renderer.revealHighlight(0, target)).toBe(true); expect(root.scrollTop).toBe(200);
    freezeHeaders = true; sticky.replaceWith(header);
    expect(renderer.revealHighlight(0, target)).toBe(true); expect(root.scrollTop).toBe(200);
    expect(renderer.revealHighlight(0, document.createElement("mark"))).toBe(false);
  });
  it("keeps repeated cell matches in one text flow and restores its original DOM", () => {
    const page = renderPage(source().pages[0]!, 96, {}, document);
    const payload = page.querySelector<HTMLElement>(".mr-cell-content")!;
    const before = payload.innerHTML;
    expect(highlightTextNodes(page, "needle")).toBe(3);
    expect(payload.childElementCount).toBe(1);
    expect(payload.firstElementChild!.querySelectorAll("mark")).toHaveLength(2);
    expect(payload.textContent).toBe("needle needle");
    clearHighlights(page);
    expect(payload.innerHTML).toBe(before);
    expect(payload.childNodes).toHaveLength(1); expect(payload.firstChild?.nodeType).toBe(Node.TEXT_NODE);
  });
  it("exposes one exact occurrence, emits after marking, and avoids duplicates on zoom", async () => {
    const { wrapper, handle, input, observed } = await fixture();
    await input.setValue("needle");
    expect(handle.getSearchState()).toMatchObject({ query: "needle", searching: true, current: null, matchCount: 0 });
    await vi.waitFor(() => expect(observed).toHaveLength(1));
    expect(handle.getSearchState()).toEqual({ query: "needle", searching: false, matchIndex: 0, matchCount: 3, current: { ...address(), occurrence: 0 } });
    expect(observed[0]).toMatchObject({ markers: 1, current: "needle", event: { source: "search", address: { ...address(), occurrence: 0 } } });
    expect(wrapper.findAll("mark.mrp-hit")).toHaveLength(3);
    expect(wrapper.find("mark.mrp-hit-current").attributes("aria-current")).toBe("true");
    const first = handle.getSearchState();
    expect(first).not.toBe(handle.getSearchState());
    expect(first.current).not.toBe(handle.getSearchState().current);
    expect(Object.isFrozen(first.current)).toBe(true);
    await wrapper.find('button[aria-label="下一个匹配"]').trigger("click");
    await vi.waitFor(() => expect(observed).toHaveLength(2));
    expect(handle.getSearchState().current).toEqual({ ...address(), occurrence: 1 });
    expect(wrapper.findAll("mark")[0]!.classes()).not.toContain("mrp-hit-current");
    expect(wrapper.findAll("mark")[1]!.classes()).toContain("mrp-hit-current");
    await wrapper.findAll("button").find(button => button.text() === "150%")!.trigger("click");
    await nextTick(); expect(observed).toHaveLength(2);
    await wrapper.find('button[aria-label="下一个匹配"]').trigger("click");
    await vi.waitFor(() => expect(observed).toHaveLength(3));
    expect(handle.getSearchState().current).toEqual({ pageIndex: 0, componentIndex: 1, occurrence: 0 });
  });

  it("clears the public address and current marker immediately and reports empty/reset snapshots", async () => {
    const { wrapper, handle, input, observed } = await fixture();
    await input.setValue("needle"); await vi.waitFor(() => expect(observed).toHaveLength(1));
    await input.setValue("absent");
    expect(handle.getSearchState().current).toBeNull(); expect(wrapper.findAll(".mrp-hit-current")).toHaveLength(0);
    await vi.waitFor(() => expect(handle.getSearchState().searching).toBe(false));
    expect(handle.getSearchState().matchCount).toBe(0); expect(observed).toHaveLength(1);
    await input.setValue("");
    expect((wrapper.emitted("search-change")!.at(-1)![0] as ReportSearchSnapshot)).toMatchObject({ query: "", current: null, matchCount: 0 });
    await input.setValue("needle"); await vi.waitFor(() => expect(observed).toHaveLength(2));
    await handle.reload();
    await vi.waitFor(() => expect(handle.getSearchState()).toEqual({ query: "", searching: false, matchIndex: 0, matchCount: 0, current: null }));
    expect(wrapper.findAll(".mrp-hit-current")).toHaveLength(0); expect(observed).toHaveLength(2);
  });

  it("completes an explicit return to the only hit while ordinary refreshes stay silent", async () => {
    const { wrapper, handle, input, observed } = await fixture();
    await input.setValue("plain"); await vi.waitFor(() => expect(observed).toHaveLength(1));
    expect(handle.getSearchState().matchCount).toBe(1);
    await wrapper.find('button[aria-label="下一个匹配"]').trigger("click");
    await vi.waitFor(() => expect(observed).toHaveLength(2));
    expect(observed[1]!.event.address).toEqual({ ...address(1), occurrence: 0 });
    await wrapper.findAll("button").find(button => button.text() === "150%")!.trigger("click");
    await nextTick(); expect(observed).toHaveLength(2);
    await wrapper.find('button[aria-label="上一个匹配"]').trigger("click");
    await vi.waitFor(() => expect(observed).toHaveLength(3));
  });

  it("emits only successful cell/field locations and cancels superseded intents", async () => {
    const { wrapper, handle, observed } = await fixture();
    const first = handle.focusCell(address());
    const second = handle.focusCell(address(1));
    expect(await first).toBe(false); expect(await second).toBe(true);
    expect(observed.map(item => item.event)).toEqual([{ source: "cell", address: address(1) }]);
    expect(document.activeElement).toBe(wrapper.findAll("td")[1]!.element);
    expect(await handle.focusField({ field: "code", datasetId: "detail", rowKey: "one" })).toBe(true);
    expect(observed[1]!.event).toEqual({ source: "field", address: address() });
    const pending = handle.focusCell(address(1));
    expect(await handle.focusField({ field: "missing" })).toBe(false);
    expect(await pending).toBe(false); expect(observed).toHaveLength(2);
    expect(await handle.focusCell({ ...address(), componentIndex: 99 })).toBe(false); expect(observed).toHaveLength(2);
    const unmounted = handle.focusCell(address()); wrapper.unmount(); wrappers.delete(wrapper);
    expect(await unmounted).toBe(false); expect(observed).toHaveLength(2);
  });

  it("keeps the active mark on a virtual remount without a second completion", async () => {
    vi.useFakeTimers();
    const plan = shallowRef<RenderPlan | null>(source()), scope = effectScope(); scopes.add(scope);
    const changed = vi.fn(), located = vi.fn();
    const state = scope.run(() => {
      const search = useReportSearch({ plan, gotoPage() {}, debounceMs: 0, highlight: highlightTextNodes, clearHighlights });
      const location = useSearchLocation({ search, changed, located });
      return { search, location };
    })!;
    const page = renderPage(source().pages[0]!, 96, {}, document); document.body.append(page);
    state.search.onInput("needle"); await vi.runAllTimersAsync();
    state.search.apply(page); const mark = state.location.mark(page, 0)!; state.location.complete(mark);
    expect(page.querySelectorAll(".mrp-hit-current")).toHaveLength(1); expect(located).toHaveBeenCalledOnce();
    const replacement = renderPage(source().pages[0]!, 96, {}, document); page.replaceWith(replacement);
    state.search.apply(replacement); const fresh = state.location.mark(replacement, 0)!; state.location.complete(fresh);
    expect(page.querySelectorAll(".mrp-hit-current")).toHaveLength(0);
    expect(replacement.querySelectorAll(".mrp-hit-current")).toHaveLength(1); expect(located).toHaveBeenCalledOnce();
    scope.stop(); scopes.delete(scope);
    expect(replacement.querySelectorAll(".mrp-hit-current")).toHaveLength(0);
  });

  it("cancels cell completion when focus synchronously changes the plan", async () => {
    const plan = shallowRef<RenderPlan | null>(source()), root = document.createElement("div");
    const holder = document.createElement("div"); holder.className = "mrp-page-holder"; holder.dataset.page = "1";
    holder.append(renderPage(plan.value!.pages[0]!, 96, {}, document)); root.append(holder); document.body.append(root);
    const located = vi.fn(), scope = effectScope(); scopes.add(scope);
    const cells = scope.run(() => useCellSelection({ plan, root: shallowRef(root), located, enabled: () => true, busy: () => false, differences: () => [], gotoPage() {}, edit: async () => {}, apply: async () => true, undo: async () => false, redo: async () => false, error() {} }))!;
    const cell = root.querySelector("td")!; cell.addEventListener("focus", () => { plan.value = source(); });
    expect(await cells.focusCell(address())).toBe(false); expect(located).not.toHaveBeenCalled();
  });

  it("supports legacy custom controllers with an empty search snapshot", () => {
    const handle = useMachReport();
    expect(() => handle.getSearchState()).toThrow(/尚未挂载/);
    const legacy: MachReportController = { reload: async () => {}, print: async () => {}, exportAs() {}, openPdfWindow() {}, gotoPage() {}, setParams() {} };
    handle.ref(legacy);
    expect(handle.getSearchState()).toEqual({ query: "", searching: false, matchIndex: 0, matchCount: 0, current: null });
    handle.ref(null); expect(() => handle.getSearchState()).toThrow(/尚未挂载/);
  });
});
