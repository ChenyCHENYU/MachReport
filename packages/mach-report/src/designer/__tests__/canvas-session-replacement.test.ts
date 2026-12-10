import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { defineReportTemplate } from "../../index";
import ReportTemplateEditor from "../ReportTemplateEditor.vue";
import type { TemplateEditorController } from "../useTemplateEditor";

const wrappers: VueWrapper[] = [];
afterEach(async () => { for (const wrapper of wrappers.splice(0)) wrapper.unmount(); await vi.dynamicImportSettled(); await flushPromises(); });
function button(wrapper: VueWrapper, label: string) { return wrapper.findAll("button").find(value => value.text() === label)!; }
async function select(wrapper: VueWrapper, index: number) { wrapper.get(`[data-canvas-component="${index}"]`).element.dispatchEvent(new FocusEvent("focus")); await nextTick(); }
function build(labels = ["A", "B"], revision = "v1") {
  return defineReportTemplate({ id: "canvas-session", name: "Session", revision, template: { pages: [{ widthMm: 80, heightMm: 55, components: labels.map((text, index) => ({
    kind: "text", nid: text, leftMm: 4 + index * 26, topMm: 4 + index * 10, widthMm: 20, heightMm: 5, text,
  })) }] } });
}
function preview(template = build()) {
  const wrapper = mount(ReportTemplateEditor, { attachTo: document.body, props: { modelValue: template, mode: "design", showSave: false }, global: { stubs: { ReportPreview: true } } });
  wrappers.push(wrapper); return wrapper;
}
async function lock(wrapper: VueWrapper, index: number) { await select(wrapper, index); await button(wrapper, "锁定组件").trigger("click"); }
describe("designer canvas session boundaries", () => {
  it.each(["button", "shortcut", "controller"] as const)("keeps session locks from moving to another component after %s undo", async method => {
    const wrapper = preview(); await lock(wrapper, 1);
    expect(wrapper.get('[data-canvas-component="1"]').classes()).toContain("is-locked");
    await select(wrapper, 0); await button(wrapper, "删除组件").trigger("click");
    expect(wrapper.findAll(".mr-canvas-component")).toHaveLength(1);
    expect(wrapper.get('[data-canvas-component="0"]').classes()).toContain("is-locked");
    if (method === "button") await wrapper.get('button[aria-label="撤销"]').trigger("click");
    else if (method === "shortcut") await wrapper.get(".mr-designer").trigger("keydown", { key: "z", ctrlKey: true });
    else (wrapper.vm as unknown as TemplateEditorController).undo?.();
    await nextTick();
    expect(wrapper.findAll(".mr-canvas-component")).toHaveLength(2);
    expect(wrapper.findAll(".mr-canvas-component.is-locked")).toHaveLength(0);
  });

  it.each(["host", "controller"] as const)("does not transfer locks or stale selection after a same-ID replacement through %s", async method => {
    const wrapper = preview(build(["Original"])); await lock(wrapper, 0);
    expect(wrapper.get(".mr-canvas-component").classes()).toContain("is-locked");
    if (method === "host") await wrapper.setProps({ modelValue: build(["Replacement"], "v2") });
    else expect((wrapper.vm as unknown as TemplateEditorController).applyTemplate?.(build(["Replacement"]).template)).toBe(true);
    await flushPromises();
    expect(wrapper.get(".mr-canvas-component").text()).toContain("Replacement");
    expect(wrapper.findAll(".mr-canvas-component.is-locked")).toHaveLength(0);
    expect(wrapper.findAll(".mr-canvas-component.is-selected")).toHaveLength(0);
    await select(wrapper, 0);
    expect(wrapper.get(".mr-component-properties").attributes("disabled")).toBeUndefined();
  });

  it("keeps locks attached through ordinary content, geometry and layer transactions", async () => {
    const wrapper = preview(); await lock(wrapper, 1); await select(wrapper, 0);
    await wrapper.get('[data-mr-control="component-text"]').setValue("Edited A");
    await wrapper.get('[data-mr-control="component-leftMm"]').setValue("10");
    expect(wrapper.get('[data-canvas-component="1"]').classes()).toContain("is-locked");
    const output = wrapper.emitted("update:modelValue")?.at(-1)?.[0] as ReturnType<typeof defineReportTemplate>;
    expect(output.template.pages[0]!.components[0]).toMatchObject({ text: "Edited A", leftMm: 10 });
    await button(wrapper, "向上移动层级").trigger("click");
    expect(wrapper.get('[data-canvas-component="0"]').text()).toContain("B");
    expect(wrapper.get('[data-canvas-component="0"]').classes()).toContain("is-locked");
    expect(wrapper.get('[data-canvas-component="1"]').text()).toContain("Edited A");
    expect(wrapper.get('[data-canvas-component="1"]').classes()).not.toContain("is-locked");
  });

  it("keeps replacement selection cleared during immediate controller undo and redo", async () => {
    const wrapper = preview(build(["Original"])); await lock(wrapper, 0);
    const api = wrapper.vm as unknown as TemplateEditorController;
    expect(api.applyTemplate?.(build(["Replacement"]).template)).toBe(true);
    api.undo?.(); api.redo?.();
    await nextTick();
    expect(wrapper.get(".mr-canvas-component").text()).toContain("Replacement");
    expect(wrapper.findAll(".mr-canvas-component.is-selected, .mr-canvas-component.is-locked")).toHaveLength(0);
  });

  it("retains locks when a replacement is invalid or disallowed by readonly policy", async () => {
    const wrapper = preview(build(["Original"])); await lock(wrapper, 0);
    const api = wrapper.vm as unknown as TemplateEditorController;
    const invalid = build(["Invalid"]).template; invalid.pages[0]!.widthMm = 0;
    expect(api.applyTemplate?.(invalid)).toBe(false);
    expect(wrapper.get(".mr-canvas-component").text()).toContain("Original");
    expect(wrapper.get(".mr-canvas-component").classes()).toContain("is-locked");
    await wrapper.setProps({ readonly: true });
    expect(api.applyTemplate?.(build(["Disallowed"]).template)).toBe(false);
    expect(wrapper.get(".mr-canvas-component").classes()).toContain("is-locked");
  });
});
