import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decode, encode } from "fast-png";
import type { PlanComponent, ReportTemplateDocument } from "../../index";
import { defineReportTemplate, parseReportTemplate } from "../../index";
import CanvasComponentInspector from "../CanvasComponentInspector.vue";
import ReportTemplateEditor from "../ReportTemplateEditor.vue";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4XmNQTX79HwAElwJz6kLp8wAAAABJRU5ErkJggg==";
const wrappers: VueWrapper[] = [];
const image = (source = PNG): PlanComponent & { kind: "image" } => ({ kind: "image", leftMm: 0, topMm: 0, widthMm: 20, heightMm: 10, imageData: source, meta: { designerPlaceholder: true, business: "kept" } });
function imageSource(document: ReportTemplateDocument): string | undefined {
  const component = document.template.pages[0]!.components[0]!;
  if (component.kind !== "image") throw new Error("Expected the image component");
  return component.imageData;
}
function inspector(component = image()) { const wrapper = mount(CanvasComponentInspector, { props: { component } }); wrappers.push(wrapper); return wrapper; }
afterEach(async () => { for (const wrapper of wrappers.splice(0)) wrapper.unmount(); vi.unstubAllGlobals(); await vi.dynamicImportSettled(); await flushPromises(); });

class Reader {
  static readonly LOADING = 1;
  static instances: Reader[] = [];
  readyState = 0;
  result: string | null = null;
  error: Error | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() { Reader.instances.push(this); }
  readAsDataURL() { this.readyState = 1; }
  abort() { this.readyState = 2; this.onabort?.(); }
  complete(source = PNG) { this.readyState = 2; this.result = source; this.onload?.(); }
}
function mockReader() { Reader.instances = []; vi.stubGlobal("FileReader", Reader); }
async function upload(wrapper: VueWrapper, file = new File(["png"], "logo.png", { type: "image/png" })) {
  const input = wrapper.get('input[type="file"]');
  Object.defineProperty(input.element, "files", { configurable: true, value: [file] });
  await input.trigger("change");
}

describe("image inspector presentation and lifecycle", () => {
  it("uses a PNG fixture with valid compressed pixels and CRCs", () => {
    const decoded = decode(Uint8Array.from(atob(PNG.split(",")[1]!), value => value.charCodeAt(0)), { checkCrc: true });
    expect({ width: decoded.width, height: decoded.height, channels: decoded.channels }).toEqual({ width: 1, height: 1, channels: 4 });
    expect([...decoded.data]).toEqual([37, 99, 235, 255]);
  });
  it("shows a safe thumbnail and dimensions without mounting the full source editor", async () => {
    const wrapper = inspector();
    expect(wrapper.find("textarea").exists()).toBe(false);
    expect(wrapper.get(".mr-image-thumbnail img").attributes("src")).toBe(PNG);
    expect(wrapper.text()).toContain("PNG · 1 × 1 px");
    const details = wrapper.get(".mr-image-source");
    expect(details.attributes("open")).toBeUndefined();
    (details.element as HTMLDetailsElement).open = true; await details.trigger("toggle");
    expect(wrapper.get("textarea").element.value).toBe(PNG);
    await wrapper.get("textarea").setValue("custom-source");
    expect(wrapper.emitted("patch")?.at(-1)).toEqual([{ imageData: "custom-source", meta: { business: "kept" } }]);
    (details.element as HTMLDetailsElement).open = false; await details.trigger("toggle");
    expect(wrapper.find("textarea").exists()).toBe(false);
  });

  it.each(["https://example.test/logo.png", "data:image/svg+xml,<svg onload='bad()'/>", "javascript:alert(1)", "data:image/png;base64,YmFk"])("does not fetch or decode an unsafe/unsupported thumbnail: %s", source => {
    const wrapper = inspector(image(source));
    expect(wrapper.find(".mr-image-thumbnail img").exists()).toBe(false);
    expect(wrapper.find("textarea").exists()).toBe(false);
    expect(wrapper.text()).toContain("来源未用于缩略图");
    expect(wrapper.emitted("patch")).toBeUndefined();
  });

  it("removes the image through the existing patch path and respects disabled controls", async () => {
    const wrapper = inspector();
    await wrapper.get('button[aria-label="移除图片"]').trigger("click");
    expect(wrapper.emitted("patch")?.at(-1)).toEqual([{ imageData: undefined, meta: { business: "kept" } }]);
    await wrapper.setProps({ disabled: true });
    const count = wrapper.emitted("patch")?.length;
    await wrapper.get('button[aria-label="移除图片"]').trigger("click");
    expect(wrapper.emitted("patch")).toHaveLength(count!);
  });

  it("removes and restores image content through real editor transactions while retaining incomplete-asset protection", async () => {
    const component = image(); component.meta = { business: "kept" };
    const original = defineReportTemplate({ id: "image-history", name: "图片事务", template: { pages: [{ widthMm: 80, heightMm: 55, components: [component] }] } });
    const wrapper = mount(ReportTemplateEditor, { props: { modelValue: original, mode: "design", save: async (document: ReportTemplateDocument) => document }, global: { stubs: { ReportPreview: true, ExcelBindingWizard: true } } }); wrappers.push(wrapper);
    await wrapper.get('[data-canvas-component="0"]').trigger("click");
    await wrapper.get('button[aria-label="移除图片"]').trigger("click");
    const latest = () => wrapper.emitted("update:modelValue")!.at(-1)![0] as ReturnType<typeof defineReportTemplate>;
    expect(() => parseReportTemplate(latest())).not.toThrow();
    expect(latest().template.pages[0]!.components[0]).toMatchObject({ meta: { business: "kept" } });
    expect(imageSource(latest())).toBeUndefined();
    expect(wrapper.vm.canApply).toBe(false); expect(wrapper.vm.saveReason).toContain("图片");
    await wrapper.get('button[aria-label="撤销"]').trigger("click");
    expect(imageSource(latest())).toBe(PNG); expect(wrapper.vm.canApply).toBe(true);
    await wrapper.get('button[aria-label="重做"]').trigger("click");
    expect(imageSource(latest())).toBeUndefined(); expect(wrapper.vm.canApply).toBe(false);
    const details = wrapper.get(".mr-image-source"); (details.element as HTMLDetailsElement).open = true; await details.trigger("toggle");
    await wrapper.get(".mr-image-source textarea").setValue(PNG);
    expect(imageSource(latest())).toBe(PNG); expect(wrapper.vm.canApply).toBe(true);
    expect(imageSource(original)).toBe(PNG);
    expect(wrapper.findAll('[role="alert"]').every(item => !item.text())).toBe(true);
  });

  it("keeps advanced source open on a same-target commit and resets it when choosing another image", async () => {
    const first = image(), second = image(); first.meta = {}; second.meta = {}; second.leftMm = 30;
    const original = defineReportTemplate({ id: "image-disclosure", name: "图片来源", template: { pages: [{ widthMm: 80, heightMm: 55, components: [first, second] }] } });
    const wrapper = mount(ReportTemplateEditor, { props: { modelValue: original, mode: "design", showSave: false }, global: { stubs: { ReportPreview: true, ExcelBindingWizard: true } } }); wrappers.push(wrapper);
    await wrapper.get('[data-canvas-component="0"]').trigger("click");
    const originalInspector = wrapper.getComponent(CanvasComponentInspector).element;
    const details = wrapper.get(".mr-image-source"); (details.element as HTMLDetailsElement).open = true; await details.trigger("toggle");
    const replacement = `data:image/png;base64,${btoa(String.fromCharCode(...encode({ width: 1, height: 1, channels: 4, data: Uint8Array.from([16, 185, 129, 255]) })))}`;
    await wrapper.get(".mr-image-source textarea").setValue(replacement);
    expect(wrapper.getComponent(CanvasComponentInspector).element).toBe(originalInspector);
    expect(wrapper.get<HTMLTextAreaElement>(".mr-image-source textarea").element.value).toBe(replacement);
    await wrapper.get('[data-canvas-component="1"]').trigger("click");
    expect(wrapper.getComponent(CanvasComponentInspector).element).not.toBe(originalInspector);
    expect(wrapper.find(".mr-image-source textarea").exists()).toBe(false);
    expect(wrapper.get(".mr-image-source").attributes("open")).toBeUndefined();
  });

  it("validates uploaded content, then keeps the host data and other metadata unchanged", async () => {
    mockReader(); const component = image(), wrapper = inspector(component);
    await upload(wrapper); Reader.instances[0]!.complete(); await flushPromises();
    expect(wrapper.emitted("patch")?.at(-1)).toEqual([{ imageData: PNG, meta: { business: "kept" } }]);
    expect(component.meta?.designerPlaceholder).toBe(true);
    await upload(wrapper); Reader.instances[1]!.complete("data:image/png;base64,YmFk"); await flushPromises();
    expect(wrapper.emitted("patch")).toHaveLength(1);
    expect(wrapper.get('[role="alert"]').text()).toBeTruthy();
  });

  it("rejects unsupported or oversized uploads before reading bytes and recovers from file read failure", async () => {
    mockReader(); const wrapper = inspector();
    await upload(wrapper, new File(["svg"], "logo.svg", { type: "image/svg+xml" }));
    const oversized = new File(["png"], "large.png", { type: "image/png" });
    Object.defineProperty(oversized, "size", { value: 4 * 1024 * 1024 + 1 });
    await upload(wrapper, oversized);
    expect(Reader.instances).toHaveLength(0); expect(wrapper.get('[role="alert"]').text()).toContain("4 MB");
    await upload(wrapper); const failed = Reader.instances[0]!;
    failed.error = new Error("read failure"); failed.onerror?.(); await flushPromises();
    expect(failed.onerror).toBeNull(); expect(wrapper.get('[role="alert"]').text()).toBe("read failure");
    expect(wrapper.emitted("patch")).toBeUndefined();
    await upload(wrapper); Reader.instances[1]!.complete(); await flushPromises();
    expect(wrapper.emitted("patch")).toHaveLength(1); expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });

  it("keeps a failed thumbnail local to the inspector without changing source content", async () => {
    const component = image(), wrapper = inspector(component);
    await wrapper.get(".mr-image-thumbnail img").trigger("error");
    expect(wrapper.find(".mr-image-thumbnail img").exists()).toBe(false);
    expect(wrapper.text()).toContain("来源未用于缩略图");
    expect(component.imageData).toBe(PNG); expect(wrapper.emitted("patch")).toBeUndefined();
  });

  it("does not retry a failed image on same-source geometry or disabled changes, but recovers for a new source", async () => {
    const component = image(), wrapper = inspector(component);
    await wrapper.get(".mr-image-thumbnail img").trigger("error");
    await wrapper.setProps({ component: { ...component, leftMm: 12, meta: { business: "updated" } } });
    expect(wrapper.find(".mr-image-thumbnail img").exists()).toBe(false);
    await wrapper.setProps({ disabled: true }); expect(wrapper.find(".mr-image-thumbnail img").exists()).toBe(false);
    await wrapper.setProps({ disabled: false }); expect(wrapper.find(".mr-image-thumbnail img").exists()).toBe(false);
    const replacement = `data:image/png;base64,${btoa(String.fromCharCode(...encode({ width: 1, height: 1, channels: 4, data: Uint8Array.from([16, 185, 129, 255]) })))}`;
    await wrapper.setProps({ component: image(replacement) });
    expect(wrapper.get(".mr-image-thumbnail img").attributes("src")).toBe(replacement);
    expect(wrapper.emitted("patch")).toBeUndefined();
  });

  it("permits an explicit successful reupload to retry the same image after a thumbnail error", async () => {
    mockReader(); const wrapper = inspector();
    await wrapper.get(".mr-image-thumbnail img").trigger("error");
    expect(wrapper.find(".mr-image-thumbnail img").exists()).toBe(false);
    await upload(wrapper); Reader.instances[0]!.complete(); await flushPromises();
    expect(wrapper.get(".mr-image-thumbnail img").attributes("src")).toBe(PNG);
    expect(wrapper.emitted("patch")).toHaveLength(1);
  });

  it("aborts in-flight upload on selection replacement and on unmount without stale patches/errors", async () => {
    mockReader(); const wrapper = inspector();
    await upload(wrapper); const first = Reader.instances[0]!;
    await wrapper.setProps({ component: image("") }); await flushPromises();
    expect(first.readyState).toBe(2); expect(first.onload).toBeNull();
    first.complete(); await flushPromises();
    expect(wrapper.emitted("patch")).toBeUndefined(); expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    await upload(wrapper); const second = Reader.instances[1]!;
    wrapper.unmount(); wrappers.splice(wrappers.indexOf(wrapper), 1); await flushPromises();
    expect(second.readyState).toBe(2); expect(second.onload).toBeNull();
    second.complete(); await flushPromises(); expect(wrapper.emitted("patch")).toBeUndefined();
  });

  it("lets only the latest upload complete and cancels it when editing becomes disabled", async () => {
    mockReader(); const wrapper = inspector();
    await upload(wrapper); const first = Reader.instances[0]!;
    await upload(wrapper); const second = Reader.instances[1]!;
    first.complete(); await flushPromises(); expect(wrapper.emitted("patch")).toBeUndefined();
    await wrapper.setProps({ disabled: true }); await flushPromises();
    expect(second.readyState).toBe(2); second.complete(); await flushPromises();
    expect(wrapper.emitted("patch")).toBeUndefined(); expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });
});
