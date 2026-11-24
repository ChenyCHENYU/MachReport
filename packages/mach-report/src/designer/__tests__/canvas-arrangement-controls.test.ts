import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineReportTemplate } from "../../index";
import ReportTemplateEditor from "../ReportTemplateEditor.vue";

const wrappers: VueWrapper[] = [];
function editor(flow = false) {
  const components = Array.from({ length: 3 }, (_, index) => ({ kind: "text" as const, nid: `text-${index}`, leftMm: 4 + index * 20, topMm: 4 + index * 8, widthMm: 14, heightMm: 5, text: `Text ${index}` }));
  const document = defineReportTemplate({ id: "arrangement", name: "排列", template: { pages: [{ widthMm: 80, heightMm: 55, components, ...(flow ? { flow: { bands: components.map(component => ({ componentIds: [component.nid], topMm: component.topMm, heightMm: component.heightMm })) } } : {}) }] } });
  const wrapper = mount(ReportTemplateEditor, { props: { modelValue: document, mode: "design", showSave: false }, global: { stubs: { ReportPreview: true, ExcelBindingWizard: true } } });
  wrappers.push(wrapper); return wrapper;
}
afterEach(async () => { for (const wrapper of wrappers.splice(0)) wrapper.unmount(); await vi.dynamicImportSettled(); await flushPromises(); });
async function select(wrapper: VueWrapper, index: number, additive = false) { await wrapper.get(`[data-canvas-component="${index}"]`).trigger("pointerdown", { button: 0, ctrlKey: additive }); }
function button(wrapper: VueWrapper, name: string) { return wrapper.findAll("button").find(item => item.text() === name)!; }

describe("contextual arrangement commands", () => {
  it("keeps one selected component focused on its properties and lock action", async () => {
    const wrapper = editor(); await select(wrapper, 0);
    expect(wrapper.find('select[aria-label="对齐选区"]').exists()).toBe(false);
    expect(button(wrapper, "水平等距")).toBeUndefined();
    expect(button(wrapper, "锁定组件")).toBeDefined();
  });

  it("explains ineffective locked selections and enables commands only for movable components", async () => {
    const wrapper = editor(); await select(wrapper, 0); await button(wrapper, "锁定组件").trigger("click");
    await select(wrapper, 1, true);
    expect(wrapper.get('select[aria-label="对齐选区"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get(".mr-canvas-arrange-reason").text()).toContain("解锁");
    await select(wrapper, 2, true);
    expect(wrapper.get('select[aria-label="对齐选区"]').attributes("disabled")).toBeUndefined();
    expect(button(wrapper, "水平等距").attributes("disabled")).toBeDefined();
    expect(wrapper.get(".mr-canvas-arrange-reason").text()).toContain("3");
    await wrapper.get('select[aria-label="对齐选区"]').setValue("left");
    const output = wrapper.emitted("update:modelValue")?.at(-1)?.[0] as ReturnType<typeof defineReportTemplate>;
    expect(output.template.pages[0]!.components.map(component => component.leftMm)).toEqual([4, 24, 24]);
    await wrapper.get('button[aria-label="撤销"]').trigger("click");
    const undo = wrapper.emitted("update:modelValue")?.at(-1)?.[0] as ReturnType<typeof defineReportTemplate>;
    expect(undo.template.pages[0]!.components.map(component => component.leftMm)).toEqual([4, 24, 44]);
  });

  it("keeps the existing complete lock protection and explains its session scope", async () => {
    const wrapper = editor(); await select(wrapper, 0); await button(wrapper, "锁定组件").trigger("click");
    expect(wrapper.get('.mr-component-properties').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-canvas-component="0"]').attributes("aria-description")).toContain("当前设计会话");
    expect(wrapper.get(".mr-canvas-arrange-reason").text()).toContain("解锁");
    await button(wrapper, "解锁组件").trigger("click");
    expect(wrapper.get('.mr-component-properties').attributes("disabled")).toBeUndefined();
  });

  it("disables geometry arrangement in a flow region with a visible reason", async () => {
    const wrapper = editor(true); await select(wrapper, 0); await select(wrapper, 1, true); await select(wrapper, 2, true);
    expect(wrapper.get('select[aria-label="对齐选区"]').attributes("disabled")).toBeDefined();
    expect(button(wrapper, "水平等距").attributes("disabled")).toBeDefined();
    expect(wrapper.get(".mr-canvas-arrange-reason").text()).toContain("区域版式");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  });

  it("explains locked flow selections without claiming that their content is editable", async () => {
    const wrapper = editor(true); await select(wrapper, 0); await button(wrapper, "锁定组件").trigger("click");
    expect(wrapper.get(".mr-canvas-arrange-reason").text()).toContain("解锁");
    expect(wrapper.get(".mr-canvas-arrange-reason").text()).not.toContain("可修改内容");
    expect(wrapper.get(".mr-component-properties").attributes("disabled")).toBeDefined();
  });
});
