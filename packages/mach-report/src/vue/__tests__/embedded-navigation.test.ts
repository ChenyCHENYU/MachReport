// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import ReportNavigation from "../ReportNavigation.vue";
import ReportSettings from "../ReportSettings.vue";
import ReportExportMenu from "../ReportExportMenu.vue";
import ReportToolbar from "../ReportToolbar.vue";
import { DEFAULT_MESSAGES } from "../config";
import { REPORT_PREVIEW_TOOLS, type ReportPreviewPreferences } from "../tools";

const wrappers: VueWrapper[] = [];
afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("keeps the directory inside the actual embedded preview and removes geometry listeners on close/unmount", async () => {
  const host = document.createElement("div"); host.className = "mach-report-preview"; document.body.append(host);
  let width = 300, height = 600;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const left = this === host ? 100 : 180, size = this === host ? width : 140;
    return { left, right: left + size, width: size, top: 50, bottom: this === host ? 50 + height : 90, height: this === host ? height : 40, x: left, y: 50, toJSON() { return {}; } };
  });
  const disconnect = vi.fn(), observe = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe = observe; disconnect = disconnect; });
  const wrapper = mount(ReportNavigation, { attachTo: host, props: { sections: [], currentPage: 1, messages: DEFAULT_MESSAGES, busy: false } }); wrappers.push(wrapper);
  await wrapper.get(".mrp-directory-trigger").trigger("click"); await nextTick();
  const panel = wrapper.get(".mrp-column-directory");
  expect(panel.attributes("style")).toContain("width: 284px");
  expect(panel.attributes("style")).toContain("left: -72px");
  expect(observe).toHaveBeenCalledWith(host);
  width = 600; window.dispatchEvent(new Event("resize")); await nextTick();
  expect(panel.attributes("style")).toContain("width: 400px");
  height = 120; window.dispatchEvent(new Event("resize")); await nextTick();
  expect(panel.attributes("style")).toContain("top: 8px");
  expect(panel.attributes("style")).toContain("max-height: 104px");
  width = 200; host.dispatchEvent(new Event("scroll")); await nextTick();
  expect(panel.attributes("style")).toContain("width: 184px");
  await wrapper.get("input").trigger("keydown", { key: "Escape" });
  expect(disconnect).toHaveBeenCalledOnce();
  const reads = vi.mocked(Element.prototype.getBoundingClientRect).mock.calls.length;
  window.dispatchEvent(new Event("resize")); window.dispatchEvent(new Event("scroll")); await nextTick();
  expect(vi.mocked(Element.prototype.getBoundingClientRect).mock.calls.length).toBe(reads);
  expect(document.activeElement).toBe(wrapper.get(".mrp-directory-trigger").element);
  await wrapper.get(".mrp-directory-trigger").trigger("click"); await nextTick();
  wrapper.unmount(); wrappers.splice(wrappers.indexOf(wrapper), 1);
  expect(disconnect).toHaveBeenCalledTimes(2);
});

it("explains preview settings scope once while preserving editing persistence information", () => {
  const preferences = Object.fromEntries(REPORT_PREVIEW_TOOLS.map(tool => [tool, false])) as ReportPreviewPreferences;
  const wrapper = mount(ReportSettings, { props: {
    messages: DEFAULT_MESSAGES, enabled: preferences, available: { ...preferences, editing: true }, section: "tools", persistedEditing: true,
  } }); wrappers.push(wrapper);
  expect(wrapper.text().split(DEFAULT_MESSAGES.settingsLocal!).length - 1).toBe(1);
  expect(wrapper.text()).toContain(DEFAULT_MESSAGES.editingSaved);
  expect(wrapper.get("footer button").text()).toBe(DEFAULT_MESSAGES.settingsReset);
});

it.each(["menu", "toolbar"] as const)("keeps standalone %s exports at the preferred width inside a small ordinary actions container", async kind => {
  const host = document.createElement("span"); host.className = "inline-actions"; document.body.append(host);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const left = this === host ? 100 : 120;
    return { left, right: left + 80, width: 80, top: 50, bottom: 90, height: 40, x: left, y: 50, toJSON() { return {}; } };
  });
  const wrapper = kind === "menu"
    ? mount(ReportExportMenu, { attachTo: host, props: { messages: DEFAULT_MESSAGES } })
    : mount(ReportToolbar, { attachTo: host, props: { messages: DEFAULT_MESSAGES, pageCount: 1, currentPage: 1, zoomMode: "fit", zoom: 1,
      showExport: true, showPrint: false, showPdfWindow: false, search: { visible: false, query: "", matchIndex: 0, matchCount: 0 }, thumbsVisible: false } });
  wrappers.push(wrapper);
  await wrapper.get(".mrp-export-trigger").trigger("click"); await nextTick();
  expect(wrapper.get(".mrp-export-panel").attributes("style")).toContain("width: 220px");
  await wrapper.get("[role=menuitem]").trigger("keydown", { key: "Escape" });
  expect(wrapper.find(".mrp-export-panel").exists()).toBe(false);
  expect(document.activeElement).toBe(wrapper.get(".mrp-export-trigger").element);
});

it("opens the export menu at the enabled boundary and navigates across grouped host actions", async () => {
  const wrapper = mount(ReportExportMenu, { attachTo: document.body, props: { messages: DEFAULT_MESSAGES, formats: ["xlsx", "pdf"],
    actions: [{ id: "original", label: "Original workbook" }, { id: "archive", label: "Unavailable archive", disabled: true }] } });
  wrappers.push(wrapper);
  const trigger = wrapper.get(".mrp-export-trigger");
  const item = (label: string) => wrapper.get(`[role="menuitem"][aria-label="${label}"]`);
  const xlsx = () => item(DEFAULT_MESSAGES.exportExcel), pdf = () => item(DEFAULT_MESSAGES.exportPdf), original = () => item("Original workbook");
  (trigger.element as HTMLElement).focus();
  await trigger.trigger("keydown", { key: "ArrowUp" }); await nextTick();
  expect(document.activeElement).toBe(original().element);
  await original().trigger("keydown", { key: "ArrowUp" });
  expect(document.activeElement).toBe(pdf().element);
  await pdf().trigger("keydown", { key: "End" });
  expect(document.activeElement).toBe(original().element);
  await original().trigger("keydown", { key: "Escape" }); await nextTick();
  expect(document.activeElement).toBe(trigger.element);
  await trigger.trigger("keydown", { key: "ArrowDown" }); await nextTick();
  expect(document.activeElement).toBe(xlsx().element);
  await xlsx().trigger("keydown", { key: "ArrowUp" });
  expect(document.activeElement).toBe(original().element);
});

it("adapts toolbar content to its observed width without applying inline-size containment", async () => {
  let width = 700, update!: ResizeObserverCallback;
  const disconnect = vi.fn();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => ({ width } as DOMRect));
  vi.stubGlobal("ResizeObserver", class { constructor(callback: ResizeObserverCallback) { update = callback; } observe() {} disconnect = disconnect; });
  const wrapper = mount(ReportToolbar, { props: { messages: DEFAULT_MESSAGES, pageCount: 1, currentPage: 1, zoomMode: "fit", zoom: 1,
    showExport: false, showPrint: false, showPdfWindow: false, search: { visible: false, query: "", matchIndex: 0, matchCount: 0 }, thumbsVisible: false } });
  wrappers.push(wrapper); await nextTick();
  expect(wrapper.get(".mrp-toolbar").classes()).toContain("mrp-toolbar-compact");
  width = 900; update([], {} as ResizeObserver); await nextTick();
  expect(wrapper.get(".mrp-toolbar").classes()).not.toContain("mrp-toolbar-compact");
  width = 0; update([], {} as ResizeObserver); await nextTick();
  expect(wrapper.get(".mrp-toolbar").classes()).not.toContain("mrp-toolbar-compact");
  wrapper.unmount(); wrappers.splice(wrappers.indexOf(wrapper), 1);
  expect(disconnect).toHaveBeenCalledOnce();
});

it("removes the toolbar resize fallback when ResizeObserver is unavailable", async () => {
  vi.stubGlobal("ResizeObserver", undefined);
  let width = 500;
  const bounds = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => ({ width } as DOMRect));
  const wrapper = mount(ReportToolbar, { props: { messages: DEFAULT_MESSAGES, pageCount: 1, currentPage: 1, zoomMode: "fit", zoom: 1,
    showExport: false, showPrint: false, showPdfWindow: false, search: { visible: false, query: "", matchIndex: 0, matchCount: 0 }, thumbsVisible: false } });
  wrappers.push(wrapper); await nextTick();
  expect(wrapper.get(".mrp-toolbar").classes()).toContain("mrp-toolbar-compact");
  width = 900; window.dispatchEvent(new Event("resize")); await nextTick();
  expect(wrapper.get(".mrp-toolbar").classes()).not.toContain("mrp-toolbar-compact");
  wrapper.unmount(); wrappers.splice(wrappers.indexOf(wrapper), 1);
  bounds.mockClear(); window.dispatchEvent(new Event("resize"));
  expect(bounds).not.toHaveBeenCalled();
});
