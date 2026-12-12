import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref, shallowRef, type Ref } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import type { RenderPlan } from "@agile-team/mach-report";
import * as core from "@agile-team/mach-report";
import { usePageRendering } from "../composables/usePageRendering";
const wrappers: VueWrapper[] = [];
let frames: Map<number, FrameRequestCallback>, frameId: number;
beforeEach(() => {
  frames = new Map(); frameId = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});
afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()); vi.unstubAllGlobals(); document.body.replaceChildren(); });
function tick(): void {
  const next = frames.entries().next().value as [number, FrameRequestCallback] | undefined;
  if (!next) throw new Error("No scheduled frame");
  frames.delete(next[0]); next[1](0);
}
function mountViewport(root: Ref<HTMLElement | null>, viewport: Ref<HTMLElement | null>, createRenderer: () => void, count = 1): VueWrapper {
  const wrapper = mount(defineComponent({ setup() {
    createRenderer();
    return () => h("div", { ref: viewport }, [h("main", { ref: root }, Array.from({ length: count }, (_, i) =>
      h("div", { class: "mrp-page-holder", "data-page": String(i + 1) })))]);
  } }), { attachTo: document.body });
  wrappers.push(wrapper); return wrapper;
}

it("reads shared viewport dimensions only once before updating adjacent pages on scroll", async () => {
  const root = ref<HTMLElement | null>(null), viewport = ref<HTMLElement | null>(null);
  const page = { layout: "wide" as const, pageWidthMm: 2000, pageHeightMm: 100, components: [{
    kind: "rect" as const, leftMm: 0, topMm: 0, widthMm: 2000, heightMm: 100,
    grid: { cells: Array.from({ length: 12 }, () => Array.from({ length: 100 }, () => ({ text: "X" }))) }
  }] };
  const plan = shallowRef<RenderPlan | null>(null);
  let renderer!: ReturnType<typeof usePageRendering>;
  const events: string[] = [];
  mountViewport(root, viewport, () => {
    renderer = usePageRendering({ plan, root, viewport, pages: () => [{ index: 0 }, { index: 1 }], priority: () => 0,
      focusToken: () => null, query: () => "", zoom: () => 1, loading: () => "", clear() {}, highlight() {},
      mounted() { events.push("mount"); }, ready() {}, error: cause => { throw cause; } });
  }, 2);
  Object.defineProperties(viewport.value!, {
    clientWidth: { get() { events.push("read"); return 240; } },
    clientHeight: { get() { events.push("read"); return 160; } }
  });
  plan.value = { schemaVersion: "fixture", pages: [page, page] };
  await nextTick(); tick();
  events.length = 0;
  viewport.value!.getBoundingClientRect = () => ({ left: 1500, top: 0 } as DOMRect);
  renderer.refreshViewport(); tick();
  expect(events).toEqual(["read", "read", "mount", "mount"]);
});

it("retains a disabled, unfocused editor during scrolling and keeps search windowed after it closes", async () => {
  const root = ref<HTMLElement | null>(null), viewport = ref<HTMLElement | null>(null), query = ref("");
  const editorToken = ref(0), highlighted = vi.fn(), mounted = vi.fn();
  const current = shallowRef<RenderPlan | null>({ schemaVersion: "1.0", pages: [{ layout: "wide", pageWidthMm: 2000, pageHeightMm: 100,
    components: [{ kind: "rect", leftMm: 0, topMm: 0, widthMm: 2000, heightMm: 100,
      grid: { cells: Array.from({ length: 10 }, (_, row) => Array.from({ length: 120 }, (_, column) => ({ text: `${row}:${column}` }))) } }] }] });
  let api!: ReturnType<typeof usePageRendering>;
  const wrapper = mountViewport(root, viewport, () => {
    api = usePageRendering({ plan: current, root, viewport, pages: () => [{ index: 0 }], priority: () => 0, focusToken: () => null,
      editorToken: () => editorToken.value, query: () => query.value, zoom: () => 1, loading: () => "Loading", clear() {}, highlight: highlighted, mounted, ready() {}, error: cause => { throw cause; } });
  });
  await nextTick();
  Object.defineProperties(viewport.value!, { clientWidth: { value: 200 }, clientHeight: { value: 200 } });
  mounted.mockClear();
  api.prioritize(0); await nextTick();
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(wrapper.findAll("td").length).toBeLessThan(200);
  const cell = wrapper.find("td").element, editor = document.createElement("span"), input = document.createElement("input");
  editor.className = "mrp-cell-editor-host"; input.disabled = true; editor.append(input); cell.append(editor);
  let shifted = false;
  viewport.value!.getBoundingClientRect = () => ({ left: shifted ? 7000 : 0, top: 0, width: 200, height: 200 } as DOMRect);
  shifted = true; api.refreshViewport(); tick();
  expect(editor.isConnected).toBe(true);
  query.value = "pending"; await nextTick();
  expect(editor.isConnected).toBe(true); expect(wrapper.findAll("td").length).toBeLessThan(200);
  editor.remove(); editorToken.value++; await nextTick();
  expect(wrapper.findAll("td").length).toBeLessThan(200); expect(highlighted).toHaveBeenCalled();
});

it("reuses the same page window across no-op refreshes without suppressing focus, freeze or search changes", async () => {
  const native = core.createPageViewportRenderer, calls = vi.fn();
  const render = vi.spyOn(core, "createPageViewportRenderer").mockImplementation((...parameters) => {
    const viewport = native(...parameters);
    return { ...viewport, update(...request) { calls(...request); return viewport.update(...request); } };
  });
  const rowReads = vi.fn();
  const cells = Array.from({ length: 12 }, (_, row) => new Proxy(Array.from({ length: 100 }, (_, column) => ({ text: `${row}:${column}` })), {
    get(row, key, receiver) { if (key === "length") rowReads(); return Reflect.get(row, key, receiver); }
  }));
  const page = { layout: "wide" as const, pageWidthMm: 2000, pageHeightMm: 100, components: [{
    kind: "rect" as const, leftMm: 0, topMm: 0, widthMm: 2000, heightMm: 100, grid: { cells }
  }] };
  const current = shallowRef<RenderPlan | null>({ schemaVersion: "fixture", pages: [page] });
  const root = ref<HTMLElement | null>(null), viewport = ref<HTMLElement | null>(null);
  const focus = ref(0), query = ref(""), columns = ref(1), highlight = vi.fn();
  let renderer!: ReturnType<typeof usePageRendering>;
  try {
    const wrapper = mountViewport(root, viewport, () => {
      renderer = usePageRendering({ plan: current, root, viewport, pages: () => [{ index: 0 }], priority: () => 0, focusToken: () => focus.value,
        frozen: () => ({ frozenColumns: columns.value }), query: () => query.value, zoom: () => 1, loading: () => "Loading",
        clear() {}, highlight, mounted() {}, ready() {}, error: cause => { throw cause; } });
    });
    await nextTick();
    Object.defineProperties(viewport.value!, { clientWidth: { value: 200 }, clientHeight: { value: 200 } });
    renderer.prioritize(0); await nextTick();
    expect(render).toHaveBeenCalledTimes(1);
    const cell = wrapper.find("td").element as HTMLElement;
    rowReads.mockClear(); calls.mockClear(); highlight.mockClear();
    focus.value++; await nextTick();
    current.value = { schemaVersion: "metadata-only", pages: [page] }; await nextTick();
    query.value = "new query"; await nextTick();
    expect(rowReads).not.toHaveBeenCalled();
    expect(calls).not.toHaveBeenCalled();
    expect(highlight).toHaveBeenCalledTimes(1);
    expect(wrapper.find("td").element).toBe(cell);
    cell.tabIndex = 0; cell.focus(); focus.value++; await nextTick();
    expect(calls).toHaveBeenCalledTimes(1);
    expect(calls.mock.calls[0]![1]).toMatchObject({ componentIndex: 0, rowIndex: 0, columnIndex: 0 });
    expect(document.activeElement).toBe(cell);
    columns.value = 2; await nextTick();
    expect(calls).toHaveBeenCalledTimes(2);
    expect(calls.mock.calls[1]![2]).toMatchObject({ frozenColumns: 2 });
    expect(render).toHaveBeenCalledTimes(1);
    expect(wrapper.find("td").element).toBe(cell);
  } finally {
    render.mockRestore();
  }
});
