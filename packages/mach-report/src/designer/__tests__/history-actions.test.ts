/* eslint-disable vue/one-component-per-file -- Independent mounted history fixtures share no session state. */
import { afterEach, describe, expect, it } from "vitest";
import { defineComponent, h, ref } from "vue";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createTableTemplate, defineReportTemplate, type ReportParamDef } from "../../index";
import ReportTemplateEditor from "../ReportTemplateEditor.vue";
import { useTemplateEditor } from "../useTemplateEditor";
import { useTemplateCanvas } from "../useTemplateCanvas";
import { toolHistoryAction } from "../history-actions";
import { TEMPLATE_HISTORY_MESSAGES } from "../history-actions";
import { TEMPLATE_EDITOR_MESSAGES, type TemplateEditorMessages } from "../messages";
import ParamEditor from "../ParamEditor.vue";

const wrappers: VueWrapper[] = [];
afterEach(() => { for (const wrapper of wrappers.splice(0)) wrapper.unmount(); });
const document = () => defineReportTemplate({ id: "actions", name: "Original", template: createTableTemplate({
  title: "Report", columns: [{ field: "id", header: "ID", widthMm: 40 }, { field: "qty", header: "Qty", widthMm: 40 }],
}) });

describe("semantic designer action feedback", () => {
  it("tracks committed column/name/canvas actions, coalesces typing and keeps no-op or rejected actions out", async () => {
    let editor!: ReturnType<typeof useTemplateEditor>, canvas!: ReturnType<typeof useTemplateCanvas>;
    const wrapper = mount(defineComponent({ setup() {
      editor = useTemplateEditor({ modelValue: document() }, () => {});
      canvas = useTemplateCanvas(editor.draft, editor.transaction);
      return () => null;
    } })); wrappers.push(wrapper);
    editor.setName("A"); editor.setName("AB");
    expect(editor.undoAction.value).toBe("模板名称修改");
    editor.setColumn(0, "widthMm", "50");
    expect(editor.undoAction.value).toBe("列宽修改");
    expect(editor.transaction(() => {}, "historyInsert")).toBe(true);
    expect(editor.undoAction.value).toBe("列宽修改");
    expect(editor.transaction(value => { value.template.pages = []; }, "historyRemove")).toBe(false);
    expect(editor.undoAction.value).toBe("列宽修改");
    editor.undo(); expect(editor.redoAction.value).toBe("列宽修改");
    editor.undo(); expect(editor.draft.value.name).toBe("Original");
    expect(editor.redoAction.value).toBe("模板名称修改");
    editor.redo(); await flushPromises();
    canvas.select({ pageIndex: 0, componentIndex: 0 });
    canvas.duplicate();
    expect(editor.undoAction.value).toBe("复制组件");
    expect(editor.canRedo.value).toBe(false);
    editor.undo(); expect(editor.redoAction.value).toBe("复制组件");
  });

  it("updates optional translations at display time and describes raw JSON without serializing action metadata", async () => {
    const messages = ref({ historyColumnWidth: "column sizing", undoAction: "Undo {action}" });
    const wrapper = mount(ReportTemplateEditor, { props: { modelValue: document(), messages: messages.value }, global: { stubs: { ReportPreview: true } } });
    wrappers.push(wrapper);
    const undo = wrapper.get('button[aria-label="撤销"]');
    await wrapper.get('[data-mr-control="column-widthMm"]').setValue("50");
    expect(undo.attributes("title")).toBe("Undo column sizing");
    expect(undo.attributes("aria-description")).toBe("Undo column sizing");
    expect(undo.find(".mr-designer-history-detail").text()).toBe("column sizing");
    await wrapper.setProps({ messages: { historyColumnWidth: "width change", undoAction: "Undo {action}" } });
    expect(undo.attributes("title")).toBe("Undo width change");
    expect(JSON.stringify(wrapper.emitted("update:modelValue"))).not.toContain("historyColumnWidth");
    await undo.trigger("click");
    expect(wrapper.get('button[aria-label="重做"]').attributes("title")).toBe("重做width change");
    await wrapper.findAll('[role="tab"]').find(tab => tab.text() === "高级")!.trigger("click");
    await wrapper.get(".mr-designer-json").setValue("{ invalid");
    expect(undo.attributes("title")).toBe("Undo JSON 修改");
    expect(wrapper.get('button[aria-label="重做"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('button[aria-label="重做"]').attributes("title")).toBe("重做");
    await undo.trigger("click");
    expect(wrapper.get(".mr-designer-json").element).toHaveProperty("value", expect.not.stringContaining("invalid"));
  });

  it("uses a generic fallback for every unknown tool identifier", () => {
    expect(["params", "rules", "excel"].map(toolHistoryAction)).toEqual(["historyParams", "historyRules", "historyExcel"]);
    for (const key of ["constructor", "toString", "__proto__", "unknown"]) expect(toolHistoryAction(key)).toBe("historyTools");
  });

  it("keeps pending parameter drafts and their applied cleanup under the same semantic action", async () => {
    let editor!: ReturnType<typeof useTemplateEditor>;
    const value = document(); value.template.params = [{ field: "plant", type: "text", label: "Plant" }];
    const wrapper = mount(defineComponent({ setup() {
      editor = useTemplateEditor({ modelValue: value }, () => {});
      return () => h(ParamEditor, { document: editor.draft.value, accept: (definitions: ReportParamDef[]) => editor.transaction(candidate => { candidate.template.params = definitions; }, "historyParams") });
    } })); wrappers.push(wrapper);
    await wrapper.get('input[aria-label="显示名称"]').setValue("Updated plant");
    await flushPromises();
    expect(editor.undoAction.value).toBe("查询参数修改");
    const apply = wrapper.findAll("button").find(button => button.text() === "校验并应用参数")!;
    await apply.trigger("click"); await flushPromises();
    expect(editor.draft.value.template.params?.[0]?.label).toBe("Updated plant");
    expect(editor.toolPending.value).toBe(false);
    expect(editor.undoAction.value).toBe("查询参数修改");
    editor.undo(); await flushPromises();
    expect(editor.draft.value.template.params?.[0]?.label).toBe("Plant");
    expect(editor.toolPending.value).toBe(true);
    expect(editor.redoAction.value).toBe("查询参数修改");
    editor.redo(); await flushPromises();
    expect(editor.draft.value.template.params?.[0]?.label).toBe("Updated plant");
    expect(editor.toolPending.value).toBe(false);
  });

  it("keeps a pre-existing complete message dictionary assignable without history labels", () => {
    const legacy: Omit<TemplateEditorMessages, keyof typeof TEMPLATE_HISTORY_MESSAGES> = TEMPLATE_EDITOR_MESSAGES;
    const compatible: TemplateEditorMessages = legacy;
    expect(compatible.undo).toBe("撤销");
  });
});
