import { afterEach, expect, it, vi } from "vitest";
import { h, nextTick, ref } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { encode } from "fast-png";
import { createTableTemplate, defineReportTemplate, type ReportTemplateDocument } from "../../index";
import { useTemplateEditor } from "../useTemplateEditor";
import { useTemplateToolDraft } from "../useTemplateToolDrafts";

const wrappers: VueWrapper[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const wrapper of wrappers.splice(0)) wrapper.unmount(); });

function harness() {
  const png = `data:image/png;base64,${Buffer.from(encode({ width: 1, height: 1, channels: 4, data: Uint8Array.from([20, 80, 160, 255]), text: { Comment: "image metadata ".repeat(1000) } })).toString("base64")}`;
  const source = defineReportTemplate({ id: "long-session", name: "Original", revision: "7", template: createTableTemplate({ columns: [{ field: "id", header: "ID" }] }) });
  for (let index = 0; index < 8; index++) source.template.pages[0]!.components.push({ kind: "image", nid: `image-${index}`, leftMm: index, topMm: index, widthMm: 10, heightMm: 10, imageData: png });
  const tool = ref(""), applied = ref("");
  let editor!: ReturnType<typeof useTemplateEditor>, lastEmitted: ReportTemplateDocument | undefined;
  const Tool = { setup() {
    useTemplateToolDraft({ key: () => "params:long-session", pending: () => tool.value !== applied.value,
      snapshot: () => JSON.stringify({ text: tool.value }), baseline: () => JSON.stringify({ text: applied.value }),
      restore(value, baseline) { tool.value = JSON.parse(value).text; applied.value = JSON.parse(baseline).text; }, reset() { tool.value = applied.value; } });
    return () => null;
  } };
  const wrapper = mount({ setup() {
    editor = useTemplateEditor({ modelValue: source }, (_event, value) => { lastEmitted = value; });
    return () => h(Tool);
  } });
  wrappers.push(wrapper);
  return { source, wrapper, editor, tool, get lastEmitted() { return lastEmitted; } };
}

it("keeps a 300-operation multi-image session from serializing unchanged documents for tool-only edits", async () => {
  const app = harness(); await nextTick();
  const stringify = vi.spyOn(JSON, "stringify");
  for (let index = 0; index < 300; index++) {
    if (index % 5 === 0) app.editor.setDescription(`metadata-${index}`);
    else app.tool.value = `tool-${index}`;
    await nextTick();
  }
  const documentEncodings = stringify.mock.calls.filter(([value]) => value !== null && typeof value === "object" && "document" in value && value.document?.id === app.source.id).length;
  expect(documentEncodings).toBe(60);
  expect(app.editor.draft.value.description).toBe("metadata-295"); expect(app.tool.value).toBe("tool-299");
  app.editor.undo(); await nextTick(); expect(app.tool.value).toBe("tool-298");
  app.editor.redo(); await nextTick(); expect(app.tool.value).toBe("tool-299");
  expect(app.editor.draft.value.revision).toBe("7");
  expect(app.source.description).toBeUndefined();
  app.lastEmitted!.template.pages[0]!.widthMm = 1;
  expect(app.editor.draft.value.template.pages[0]!.widthMm).not.toBe(1);
  app.wrapper.unmount(); wrappers.splice(wrappers.indexOf(app.wrapper), 1);
  stringify.mockClear(); app.tool.value = "after unmount"; await nextTick();
  expect(stringify).not.toHaveBeenCalled();
});
