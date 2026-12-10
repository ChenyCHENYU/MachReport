import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import ReportDocumentPreview from "../ReportDocumentPreview.vue";
import { page, windowAt } from "./document-fixture";
import { createReportDocumentSource, type ReportDocumentSource, type ReportDocumentWindowRequest } from "../../server/document-source";
import { createMemoryReportDocumentStore } from "../../server/document-store";
import { RENDER_PLAN_SCHEMA_VERSION } from "../../schema/render-plan";
import type { ReportRuntimeExportResult } from "../../server/types";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { provideMachReportConfig } from "../config";

const wrappers: VueWrapper[] = []; afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function preview(source: ReportDocumentSource, onExported?: (output: ReportRuntimeExportResult) => void) { const wrapper = mount(ReportDocumentPreview, { props: { source, height: "550px", onExported }, attachTo: document.body }); wrappers.push(wrapper); return wrapper; }
async function clickPdfExport(wrapper: VueWrapper): Promise<void> {
  await wrapper.get(".mrp-export-trigger").trigger("click");
  await wrapper.findAll('[role="menuitem"]').find(button => button.text().includes("PDF"))!.trigger("click");
}
interface Handle { gotoPage(page: number): Promise<void>; reload(): Promise<void>; cancel(): void; export(format: "pdf" | "xlsx"): Promise<ReportRuntimeExportResult> }
describe("remote page-window preview", () => {
  it("does not offer a complete file for a document without committed pages", async () => {
    const wrapper = preview({ load: async () => windowAt(0, 0), export: vi.fn() });
    await vi.waitFor(() => expect(wrapper.text()).toContain("共 0 页"));
    expect(wrapper.find(".mrp-export-trigger").exists()).toBe(false);
    await expect((wrapper.vm as unknown as Handle).export("pdf")).rejects.toMatchObject({ code: "export" });
  });
  it("uses global footer/keyboard navigation while retaining only the active page in DOM", async () => {
    const load = vi.fn(async ({ fromPage }: { fromPage: number }) => windowAt(fromPage)); const wrapper = preview({ load });
    await vi.waitFor(() => expect(wrapper.find(".mr-page").text()).toContain("Page 1"));
    expect(wrapper.find(".mrp-pageinfo").text()).toBe("1 / 10000"); expect(wrapper.findAll(".mr-page")).toHaveLength(1);
    expect(wrapper.find(".mrp-search-toggle").exists()).toBe(false); expect(wrapper.find(".mrp-export-trigger").exists()).toBe(false);
    await wrapper.find(".mrp-body").trigger("keydown", { key: "End" });
    await vi.waitFor(() => expect(wrapper.find(".mr-page").text()).toContain("Page 10000")); expect(wrapper.find(".mrp-pageinfo").text()).toBe("10000 / 10000");
    expect(load).toHaveBeenCalledTimes(2); await expect((wrapper.vm as unknown as Handle).gotoPage(0)).rejects.toMatchObject({ code: "param" });
  });
  it.each([1, 50])("leaves native scroll keys available at document boundaries (%i pages)", async pageCount => {
    const load = vi.fn(async (input: ReportDocumentWindowRequest) => windowAt(input.fromPage, pageCount));
    const wrapper = preview({ load });
    const key = (value: string) => {
      const event = new KeyboardEvent("keydown", { key: value, cancelable: true, bubbles: true });
      wrapper.get(".mrp-body").element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await vi.waitFor(() => expect(wrapper.find(".mr-page").text()).toContain("Page 1"));
    expect(key("PageUp")).toBe(false);
    expect(key("Home")).toBe(false);
    if (pageCount > 1) {
      expect(key("End")).toBe(true);
      await vi.waitFor(() => expect(wrapper.find(".mr-page").text()).toContain("Page 50"));
    }
    expect(key("PageDown")).toBe(false);
    expect(key("End")).toBe(false);
    expect(load).toHaveBeenCalledTimes(pageCount === 1 ? 1 : 2);
    expect(wrapper.emitted("loaded")).toHaveLength(pageCount === 1 ? 1 : 2);
  });
  it("retries a failed page in place against the already pinned version", async () => {
    let unavailable = true;
    const load = vi.fn(async (input: ReportDocumentWindowRequest) => {
      if (input.fromPage === 24 && unavailable) throw new Error("Unavailable");
      return windowAt(input.fromPage, 50);
    });
    const wrapper = preview({ load, export: vi.fn() });
    await vi.waitFor(() => expect(wrapper.get(".mrp-pageinfo").text()).toBe("1 / 50"));
    const handle = wrapper.vm as unknown as Handle;
    await handle.gotoPage(50);
    await handle.gotoPage(25);
    expect(wrapper.get(".mrp-pageinfo").text()).toBe("50 / 50");
    expect(wrapper.get('[role="alert"]').text()).toBe("Unavailable");
    expect(wrapper.find(".mrp-export-trigger").exists()).toBe(false);
    unavailable = false;
    await wrapper.get(".mrp-document-error button").trigger("click");
    await vi.waitFor(() => expect(wrapper.get(".mr-page").text()).toBe("Page 25"));
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(wrapper.find(".mrp-export-trigger").exists()).toBe(true);
    expect(load.mock.calls.map(([input]) => [input.fromPage, input.version])).toEqual([[0, undefined], [49, "v1"], [24, "v1"], [24, "v1"]]);
  });
  it("preserves the displayed page after failure, refreshes versions explicitly, and never enables partial export", async () => {
    let fail = false, version = "v1";
    const wrapper = preview({ load: async input => { if (fail) throw new Error("Unavailable"); return windowAt(input.fromPage, 100, version); } });
    await vi.waitFor(() => expect(wrapper.text()).toContain("Page 1")); const handle = wrapper.vm as unknown as Handle;
    fail = true; await handle.gotoPage(10); expect(wrapper.find(".mr-page").text()).toContain("Page 1"); expect(wrapper.find('[role="alert"]').text()).toBe("Unavailable");
    fail = false; version = "v2"; await handle.reload(); await vi.waitFor(() => expect(wrapper.text()).toContain("Page 1"));
    expect(wrapper.emitted("loaded")?.at(-1)?.[0]).toMatchObject({ version: "v2" });
    await expect(handle.export("pdf")).rejects.toMatchObject({ code: "export" });
  });
  it("validates complete backend export metadata and rejects a single-page substitute", async () => {
    let pages = 1;
    const exporter = vi.fn(async (): Promise<ReportRuntimeExportResult> => ({ bytes: new Uint8Array([37, 80, 68, 70]), format: "pdf", contentType: "application/pdf", stats: { rows: 2, cells: 2, pages, durationMs: 0 }, diagnostics: [], revisions: {} }));
    const wrapper = preview({ load: async input => windowAt(input.fromPage, 50), export: exporter });
    await vi.waitFor(() => expect(wrapper.text()).toContain("Page 1")); const handle = wrapper.vm as unknown as Handle;
    await expect(handle.export("pdf")).rejects.toThrow(/页数/); expect(wrapper.emitted("exported")).toBeUndefined();
    pages = 50; expect((await handle.export("pdf")).stats.pages).toBe(50); expect(exporter.mock.calls).toHaveLength(2);
    expect(wrapper.emitted("exported")).toHaveLength(1); expect(wrapper.findAll(".mr-page")).toHaveLength(1);
  });
  it("shows building/failed committed boundaries without offering full export", async () => {
    let failed = false;
    const wrapper = preview({ load: async input => { const result = windowAt(input.fromPage, 2); result.manifest.state = failed ? "failed" : "building"; result.manifest.revision = failed ? 3 : 2; if (failed) result.manifest.failure = { code: "generation", message: "Stopped" }; return result; }, export: vi.fn() });
    await vi.waitFor(() => expect(wrapper.text()).toContain("生成中")); expect(wrapper.find(".mrp-export-trigger").exists()).toBe(false);
    failed = true; await (wrapper.vm as unknown as Handle).reload(); expect(wrapper.text()).toContain("生成已停止"); await vi.waitFor(() => expect(wrapper.text()).toContain("Page 1"));
  });
  it("renders the first committed page after refreshing the same building version", async () => {
    const store = createMemoryReportDocumentStore(), identity = { scope: "tenant", id: "progressive" };
    const initial = await store.create({ ...identity, version: "v1", plan: { schemaVersion: RENDER_PLAN_SCHEMA_VERSION } });
    const wrapper = preview(createReportDocumentSource(store, identity));
    await vi.waitFor(() => expect(wrapper.text()).toContain("生成中 · 已就绪 0 页"));
    expect(wrapper.find(".mr-page").exists()).toBe(false);
    const published = await store.append(initial.scope, initial.id, initial.version, initial.revision, page(0));
    const handle = wrapper.vm as unknown as Handle;
    await handle.reload();
    expect(wrapper.text()).toContain("生成中 · 已就绪 1 页");
    await vi.waitFor(() => expect(wrapper.find(".mr-page").exists()).toBe(true));
    expect(wrapper.get(".mr-page").text()).toBe("Page 1");
    const rendered = wrapper.get(".mr-page").element;
    await store.complete(published.scope, published.id, published.version, published.revision);
    await handle.reload();
    expect(wrapper.text()).toContain("共 1 页");
    expect(wrapper.get(".mr-page").element).toBe(rendered);
  });
  it("does not fetch document pages while rendering on the server", async () => {
    const load = vi.fn(async input => windowAt(input.fromPage));
    await renderToString(createSSRApp(ReportDocumentPreview, { source: { load } }));
    expect(load).not.toHaveBeenCalled();
  });
  it("keeps remote full-document exports independent of local PDF font loading", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("No frontend fonts")); vi.stubGlobal("fetch", fetch);
    const Parent = defineComponent({ setup() { provideMachReportConfig({ pdfFontUrl: "/remote-only.ttf" }); return () => h(ReportDocumentPreview, { source: { load: async (input: ReportDocumentWindowRequest) => windowAt(input.fromPage, 2), export: vi.fn() } }); } });
    const wrapper = mount(Parent, { attachTo: document.body }); wrappers.push(wrapper);
    await vi.waitFor(() => expect(wrapper.text()).toContain("Page 1"));
    expect(wrapper.find(".mrp-export-trigger").exists()).toBe(true);
    expect(fetch).not.toHaveBeenCalled(); expect(wrapper.find(".mrp-export-warning").exists()).toBe(false);
  });
  it("does not let a late navigation replace the newest child preview", async () => {
    const pending = new Map<number, (value: ReturnType<typeof windowAt>) => void>();
    const wrapper = preview({ load: input => input.fromPage === 0 ? Promise.resolve(windowAt(0, 50)) : new Promise(resolve => { pending.set(input.fromPage, resolve); }) });
    await vi.waitFor(() => expect(wrapper.find(".mr-page").text()).toContain("Page 1"));
    const handle = wrapper.vm as unknown as Handle, old = handle.gotoPage(10), current = handle.gotoPage(20);
    await vi.waitFor(() => expect(pending.size).toBe(2));
    pending.get(19)!(windowAt(19, 50)); await current;
    await vi.waitFor(() => expect(wrapper.find(".mr-page").text()).toContain("Page 20"));
    pending.get(9)!(windowAt(9, 50)); await old;
    expect(wrapper.find(".mr-page").text()).toContain("Page 20"); expect(wrapper.find(".mrp-pageinfo").text()).toBe("20 / 50");
    expect(wrapper.emitted("error")).toBeUndefined();
  });
  it("cancels in-flight full export and stale child loads when the source changes", async () => {
    let finish!: (value: ReportRuntimeExportResult) => void;
    const source: ReportDocumentSource = { load: async input => windowAt(input.fromPage, 5), export: () => new Promise(resolve => { finish = resolve; }) };
    const wrapper = preview(source); await vi.waitFor(() => expect(wrapper.find(".mr-page").text()).toContain("Page 1"));
    const result = (wrapper.vm as unknown as Handle).export("pdf").catch(cause => cause);
    await wrapper.setProps({ source: { load: async (input: ReportDocumentWindowRequest) => { const value = windowAt(input.fromPage, 2, "v2"); value.pages[0]!.components[0]!.text = "Replacement"; return value; } } });
    expect(await result).toMatchObject({ name: "AbortError" });
    finish({ bytes: new Uint8Array([37, 80, 68, 70]), format: "pdf", contentType: "application/pdf", stats: { rows: 0, cells: 0, pages: 5, durationMs: 0 }, diagnostics: [], revisions: {} });
    await vi.waitFor(() => expect(wrapper.find(".mr-page").text()).toBe("Replacement"));
    expect(wrapper.emitted("exported")).toBeUndefined(); expect(wrapper.emitted("error")).toBeUndefined();
  });
  it.each(["in the listener", "in a microtask", "on unmount"])("does not start a stale download when cancelled %s", async (when) => {
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const createUrl = vi.spyOn(URL, "createObjectURL");
    const output: ReportRuntimeExportResult = { bytes: new Uint8Array([37, 80, 68, 70]), format: "pdf", contentType: "application/pdf", stats: { rows: 0, cells: 0, pages: 2, durationMs: 0 }, diagnostics: [], revisions: {} };
    const onExported = vi.fn(() => {
      const cancel = () => (wrapper.vm as unknown as Handle).cancel();
      if (when === "in a microtask") queueMicrotask(cancel);
      else if (when === "on unmount") { wrappers.splice(wrappers.indexOf(wrapper), 1); wrapper.unmount(); }
      else cancel();
    });
    const wrapper = preview({ load: async input => windowAt(input.fromPage, 2), export: async () => output }, onExported);
    await vi.waitFor(() => expect(wrapper.find(".mr-page").text()).toContain("Page 1"));
    await clickPdfExport(wrapper);
    await flushPromises();
    expect(onExported).toHaveBeenCalledExactlyOnceWith(output);
    expect(createUrl).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(wrapper.emitted("error")).toBeUndefined();
  });
  it("treats a regular Error named AbortError as cancellation in the export menu", async () => {
    const wrapper = preview({ load: async input => windowAt(input.fromPage, 2), export: async () => { throw Object.assign(new Error("Adapter cancelled"), { name: "AbortError" }); } });
    await vi.waitFor(() => expect(wrapper.find(".mr-page").text()).toContain("Page 1"));
    await clickPdfExport(wrapper);
    await vi.waitFor(() => expect(wrapper.find('[aria-busy="true"]').exists()).toBe(false));
    expect(wrapper.emitted("error")).toBeUndefined(); expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });
});
