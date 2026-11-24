import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick, watch } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createTableTemplate, defineReportTemplate } from "../../index";
import * as serialization from "../../source/template-serialization";
import { useTemplateEditor } from "../useTemplateEditor";

const wrappers: VueWrapper[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const wrapper of wrappers.splice(0)) wrapper.unmount(); });
function harness() {
  let editor!: ReturnType<typeof useTemplateEditor>;
  const source = defineReportTemplate({ id: "transactions", name: "Original", revision: "7", template: createTableTemplate({
    columns: Array.from({ length: 300 }, (_, index) => ({ field: `field${index}`, header: `Field ${index}`, widthMm: 20 })), layout: "wide",
  }) });
  const wrapper = mount({ setup() { editor = useTemplateEditor({ modelValue: source }, (_event, _value) => {}); return () => null; } });
  wrappers.push(wrapper);
  return { source, wrapper, editor };
}

describe("atomic transaction snapshots", () => {
  it("serializes a validated candidate once and still observes subsequent nested edits", async () => {
    const { editor, source } = harness();
    const stringify = vi.spyOn(serialization, "stringifyValidatedTemplate");
    expect(editor.transaction(value => { value.template.pages[0]!.widthMm += 10; }, "historyPage")).toBe(true);
    expect(stringify).toHaveBeenCalledTimes(1);
    expect(editor.validation.value.ok).toBe(true);
    expect(editor.dirty.value).toBe(true);
    expect(JSON.parse(editor.json.value).revision).toBe("7");
    expect(source.template.pages[0]!.widthMm).not.toBe(editor.draft.value.template.pages[0]!.widthMm);
    editor.setColumn(0, "header", "Edited deeply");
    expect(stringify).toHaveBeenCalledTimes(2);
    expect(editor.json.value).toContain("Edited deeply");
    editor.undo(); await nextTick();
    expect(editor.json.value).not.toContain("Edited deeply");
    editor.redo(); await nextTick();
    expect(editor.json.value).toContain("Edited deeply");
    expect(editor.draft.value.revision).toBe("7");
  });

  it("keeps a failed candidate private and retains valid/invalid draft history", () => {
    const { editor } = harness();
    const before = editor.draft.value, json = editor.json.value;
    const observations: string[] = [];
    const stop = watch(editor.draft, value => observations.push(value.name), { flush: "sync" });
    expect(editor.transaction(value => { value.template.pages = []; })).toBe(false);
    expect(editor.draft.value).toBe(before);
    expect(editor.json.value).toBe(json);
    expect(editor.canUndo.value).toBe(false);
    const original = serialization.stringifyValidatedTemplate;
    vi.spyOn(serialization, "stringifyValidatedTemplate").mockImplementation(value => {
      if (value.name === "oversized") throw new RangeError("formatted JSON budget");
      return original(value);
    });
    expect(editor.transaction(value => { value.name = "oversized"; })).toBe(false);
    expect(editor.error.value).toBe("formatted JSON budget");
    expect(editor.draft.value).toBe(before);
    expect(observations).toEqual([]);
    expect(editor.transaction(value => { value.name = "Accepted"; })).toBe(true);
    expect(observations).toEqual(["Accepted"]);
    stop();
    expect(editor.validation.value.ok).toBe(true);
    editor.setName(""); expect(editor.validation.value.ok).toBe(false);
    editor.undo(); expect(editor.draft.value.name).toBe("Accepted");
    editor.redo(); expect(editor.validation.value.ok).toBe(false);
  });
});
