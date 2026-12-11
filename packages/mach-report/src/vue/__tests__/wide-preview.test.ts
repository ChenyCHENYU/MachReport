import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { effectScope } from "vue";
import type { RenderPlan } from "@agile-team/mach-report";
import ReportPreview from "../ReportPreview.vue";
import { useZoom } from "../composables/useZoom";

const wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem("mach-report:ui");
  localStorage.removeItem("mach-report:ui:wide");
});

function widePlan(): RenderPlan {
  return {
    schemaVersion: "wide-preview-test",
    pages: [{
      layout: "wide", pageWidthMm: 2500, pageHeightMm: 297,
      components: [
        { kind: "text", leftMm: 2400, topMm: 10, widthMm: 90, heightMm: 10, text: "远右命中" },
        { kind: "text", leftMm: 2400, topMm: 30, widthMm: 90, heightMm: 10, text: "远右命中" }
      ]
    }]
  };
}

async function mountWide() {
  const wrapper = mount(ReportPreview, {
    props: { reportId: "wide", fetcher: async () => widePlan(), showExport: false, showPdfWindow: false },
    attachTo: document.body
  });
  wrappers.push(wrapper);
  await vi.waitFor(() => expect(wrapper.find(".mr-page").exists()).toBe(true));
  return wrapper;
}

describe("宽表预览", () => {
  it.each(["raw", "fit"])("合并 %s 模式的尺寸观察回调，在下一帧更新布局并在卸载时取消", async (mode) => {
    const observers: Array<{ notify(): void; observed?: Element; disconnect: ReturnType<typeof vi.fn> }> = [];
    vi.stubGlobal("ResizeObserver", class {
      observed?: Element;
      constructor(readonly notify: () => void) { observers.push(this); }
      observe(element: Element) { this.observed = element; }
      disconnect = vi.fn();
    });
    let frame = 0;
    const request = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(() => ++frame);
    const cancel = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});
    const wrapper = await mountWide();
    const body = wrapper.find(".mrp-body").element;
    const viewport = observers.find(observer => observer.observed === body);
    expect(viewport).toBeDefined();
    const notify = () => viewport!.notify();
    let width = 1440;
    const readWidth = vi.fn(() => width);
    Object.defineProperty(body, "clientWidth", { get: readWidth });
    if (mode === "fit") {
      await wrapper.findAll("button").find(button => button.text() === "适宽")!.trigger("click");
      expect(wrapper.find(".mrp-scale").classes()).toContain("mrp-wide-fit");
      readWidth.mockClear();
    }
    const readHeight = vi.fn(() => 400);
    Object.defineProperty(body, "clientHeight", { get: readHeight });
    const frameCount = mode === "fit" ? 2 : 1;
    const before = request.mock.calls.length;
    notify(); notify();
    expect(request.mock.calls.length).toBe(before + frameCount);
    expect(readHeight).not.toHaveBeenCalled();
    expect(readWidth).not.toHaveBeenCalled();
    width = 1000;
    for (const [callback] of request.mock.calls.slice(before)) callback(0);
    await flushPromises();
    expect(readHeight).toHaveBeenCalled();
    if (mode === "fit") {
      expect(readWidth.mock.invocationCallOrder[0]).toBeLessThan(readHeight.mock.invocationCallOrder[0]!);
      const transform = wrapper.find(".mrp-scale-inner").attributes("style")!;
      const scale = Number(transform.match(/scale\(([^)]+)\)/)![1]);
      expect(scale).toBeCloseTo(952 / (2500 * 96 / 25.4));
    }
    const next = request.mock.calls.length;
    notify(); notify();
    expect(request.mock.calls.length).toBe(next + frameCount);
    const pendingIds = request.mock.results.slice(next).map(result => result.value);
    wrapper.unmount(); wrappers.pop();
    for (const id of pendingIds) expect(cancel).toHaveBeenCalledWith(id);
    for (const observer of observers) expect(observer.disconnect).toHaveBeenCalledOnce();
    const count = request.mock.calls.length;
    for (const observer of observers) observer.notify();
    expect(request.mock.calls.length).toBe(count);
  });
  it("默认实际字号，纸张与宽表分别恢复缩放偏好", async () => {
    localStorage.setItem("mach-report:ui", JSON.stringify({ zoomMode: 150 }));
    const wrapper = await mountWide();
    expect(wrapper.classes()).toContain("mrp-wide-report");
    expect(wrapper.find(".mrp-scale-inner").attributes("style")).toContain("scale(1)");
    await wrapper.findAll("button").find((button) => button.text() === "150%")!.trigger("click");
    await vi.waitFor(() => expect(JSON.parse(localStorage.getItem("mach-report:ui:wide")!).zoomMode).toBe(150));
    expect(JSON.parse(localStorage.getItem("mach-report:ui")!).zoomMode).toBe(150);
    wrapper.unmount();
    wrappers.pop();
    const restored = await mountWide();
    expect(restored.find(".mrp-scale-inner").attributes("style")).toContain("scale(1.5)");
  });

  it("适宽以最宽页计算，超宽表不受30%下限限制", async () => {
    const plan = widePlan();
    plan.pages.unshift({ pageWidthMm: 210, pageHeightMm: 297, components: [] });
    const wrapper = mount(ReportPreview, {
      props: { reportId: "mixed", fetcher: async () => plan, autoLoad: false, showExport: false, showPdfWindow: false }
    });
    wrappers.push(wrapper);
    Object.defineProperty(wrapper.find(".mrp-body").element, "clientWidth", { value: 1000 });
    await (wrapper.vm as unknown as { reload(): Promise<void> }).reload();
    const expected = 952 / (2500 * 96 / 25.4);
    await vi.waitFor(() => {
      const transform = wrapper.find(".mrp-scale-inner").attributes("style")!;
      expect(Number(transform.match(/scale\(([^)]+)\)/)![1])).toBeCloseTo(expected);
    });
    expect(expected).toBeLessThan(0.3);
  });

  it("搜索及同页下一处命中会滚动到远右单元格", async () => {
    const scroll = vi.fn();
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(scroll);
    const wrapper = await mountWide();
    await wrapper.find('button[aria-label="内容搜索"]').trigger("click");
    await wrapper.find("input.mrp-search-input").setValue("远右命中");
    await vi.waitFor(() => expect(wrapper.find(".mrp-search-count").text()).toBe("1/2"));
    await vi.waitFor(() => expect(scroll).toHaveBeenCalledOnce());
    expect(scroll.mock.contexts[0]).toBe(wrapper.findAll("mark")[0]!.element);
    await wrapper.find('button[aria-label="下一个匹配"]').trigger("click");
    await vi.waitFor(() => expect(wrapper.find(".mrp-search-count").text()).toBe("2/2"));
    await vi.waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
    expect(scroll.mock.contexts[1]).toBe(wrapper.findAll("mark")[1]!.element);
  });

  it.each(["wide" as const, undefined])("完整页网格在 %s 版式下仍将搜索命中滚入视口", async (layout) => {
    const source = widePlan();
    source.pages[0]!.layout = layout;
    source.pages[0]!.components = [{ kind: "rect", leftMm: 2400, topMm: 10, widthMm: 90, heightMm: 10,
      grid: { cells: [[{ text: "远右单元格" }]] } }];
    const scroll = vi.fn();
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(scroll);
    const wrapper = mount(ReportPreview, { attachTo: document.body, props: { reportId: "full-grid", fetcher: async () => source, showExport: false, showPdfWindow: false } });
    wrappers.push(wrapper);
    await vi.waitFor(() => expect(wrapper.find("td").exists()).toBe(true));
    await wrapper.find('button[aria-label="内容搜索"]').trigger("click");
    await wrapper.find("input.mrp-search-input").setValue("远右单元格");
    await vi.waitFor(() => expect(wrapper.find(".mrp-search-count").text()).toBe("1/1"));
    await vi.waitFor(() => expect(scroll).toHaveBeenCalledOnce());
    expect(scroll.mock.contexts[0]).toBe(wrapper.find("mark").element);
  });
});

describe("缩放边界与取消", () => {
  it("手动缩放取消排队的适宽，异常百分比不会污染状态，卸载取消rAF", () => {
    let frame: FrameRequestCallback | undefined;
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => { frame = callback; return 7; });
    const cancel = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});
    const viewport = document.createElement("div");
    Object.defineProperty(viewport, "clientWidth", { value: 1000 });
    const scope = effectScope();
    const state = scope.run(() => useZoom(() => ({ viewport, pageWidthPx: 10000 })))!;
    state.applyFitZoom();
    state.setZoom(100);
    expect(cancel).toHaveBeenCalledWith(7);
    frame?.(0);
    expect(state.zoom.value).toBe(1);
    state.setZoom(Number.NaN);
    state.setZoom(Infinity);
    expect(state.zoom.value).toBe(1);
    state.setZoom(0);
    expect(state.zoom.value).toBe(0.3);
    state.setZoom(999);
    expect(state.zoom.value).toBe(3);
    state.setZoom("fit");
    expect(state.zoom.value).toBe(952 / 10000);
    state.applyFitZoom();
    state.applyFitZoom();
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2);
    scope.stop();
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});
