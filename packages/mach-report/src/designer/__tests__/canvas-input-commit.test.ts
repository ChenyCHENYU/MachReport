import { mount, type VueWrapper } from "@vue/test-utils";
import { h, nextTick, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineReportTemplate } from "../../index";
import type { CanvasSelection } from "../canvas-commands";
import TemplateDesignCanvas from "../TemplateDesignCanvas.vue";
const cleanup: Array<() => void> = [];
afterEach(() => { cleanup.splice(0).forEach(close => close()); vi.restoreAllMocks(); });
function fixture(reject = false, tag: "input" | "textarea" | "select" = "input") {
  const events: string[] = [], values = ["old-0", "old-1"];
  const selection = ref<CanvasSelection>({ pageIndex: 0, componentIndex: 0 });
  const accepted = vi.fn(() => !reject);
  const document = defineReportTemplate({ id: "input-boundary", name: "边界", template: { pages: [{ widthMm: 80, heightMm: 55, components: [
    { kind: "text", leftMm: 4, topMm: 4, widthMm: 20, heightMm: 5, text: "First" },
    { kind: "text", leftMm: 30, topMm: 15, widthMm: 20, heightMm: 5, text: "Second" },
    { kind: "list", dataset: "detail", leftMm: 4, topMm: 30, widthMm: 40, rowHeightMm: 5, columns: [{ field: "id", header: "编号", widthMm: 40 }] },
  ] }] } });
  const host = globalThis.document.createElement("div"); globalThis.document.body.append(host);
  const wrapper = mount({ setup: () => () => h("div", { class: "mr-designer" }, [
    h(tag, { class: "native-edit", onChange: (event: Event) => { events.push(`commit:${selection.value.componentIndex}`); if (!reject) values[selection.value.componentIndex] = (event.target as HTMLInputElement).value; } }, tag === "select" ? [h("option", { value: "old-0" }, "old"), h("option", { value: "edited" }, "edited")] : undefined),
    h(TemplateDesignCanvas, { document, pageIndex: 0, selection: selection.value, disabled: true, beforeSelect: accepted, onSelect: (next: CanvasSelection) => { events.push(`select:${next.componentIndex}`); selection.value = next; } }),
  ]) }, { attachTo: host });
  const input = wrapper.get< HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(".native-edit").element;
  input.value = "old-0"; input.focus(); input.value = "edited";
  const blur = input.blur.bind(input);
  let committedValue = "old-0";
  // Happy DOM does not synthesize native commit-on-blur; browsers do. The E2E
  // counterpart verifies this exact event sequence with an actual textarea.
  const commit = vi.spyOn(input, "blur").mockImplementation(() => {
    if (input.value !== committedValue) { committedValue = input.value; input.dispatchEvent(new Event("change", { bubbles: true })); }
    blur();
  });
  cleanup.push(() => { wrapper.unmount(); host.remove(); });
  return { wrapper, input, selection, accepted, events, values, commit };
}
async function choose(wrapper: VueWrapper, entry: "pointer" | "header" | "focus" | "keyboard-click") {
  if (entry === "header") await wrapper.get('.mr-canvas-table-row.is-header > div').trigger("pointerdown", { button: 0 });
  else await wrapper.get('[data-canvas-component="1"]').trigger(entry === "pointer" ? "pointerdown" : entry === "focus" ? "focus" : "click", { button: 0, detail: 0 });
}
describe("canvas input commit boundary", () => {
  it.each(["pointer", "header", "focus", "keyboard-click"] as const)("commits the old component before %s changes selection", async entry => {
    const current = fixture(); await choose(current.wrapper, entry);
    expect(current.events).toEqual(["commit:0", `select:${entry === "header" ? 2 : 1}`]);
    expect(current.values).toEqual(["edited", "old-1"]); expect(current.commit).toHaveBeenCalledOnce();
  });
  it.each(["input", "textarea", "select"] as const)("keeps a rejected %s edit and focus on the original component", async tag => {
    const current = fixture(true, tag); await choose(current.wrapper, "pointer");
    expect(current.events).toEqual(["commit:0"]); expect(current.selection.value.componentIndex).toBe(0);
    expect(current.input.value).toBe("edited"); expect(globalThis.document.activeElement).toBe(current.input);
    await choose(current.wrapper, "pointer");
    expect(current.events).toEqual(["commit:0"]); expect(current.selection.value.componentIndex).toBe(0);
    expect(globalThis.document.activeElement).toBe(current.input);
    expect(current.values).toEqual(["old-0", "old-1"]);
  });
  it("does not leave an invalid native control or touch a different designer/host form", async () => {
    const first = fixture(); vi.spyOn(first.input, "checkValidity").mockReturnValue(false);
    const report = vi.spyOn(first.input, "reportValidity").mockReturnValue(false);
    await choose(first.wrapper, "pointer"); expect(first.selection.value.componentIndex).toBe(0);
    expect(first.commit).not.toHaveBeenCalled(); expect(first.input.value).toBe("edited");
    expect(report).toHaveBeenCalledOnce();
    const second = fixture(); first.input.focus(); first.commit.mockClear(); second.commit.mockClear();
    await choose(second.wrapper, "pointer"); expect(first.commit).not.toHaveBeenCalled(); expect(second.commit).not.toHaveBeenCalled();
    expect(second.selection.value.componentIndex).toBe(1);
    const outside = globalThis.document.createElement("input"); globalThis.document.body.append(outside); outside.focus();
    const blur = vi.spyOn(outside, "blur");
    await choose(second.wrapper, "header"); expect(blur).not.toHaveBeenCalled(); outside.remove();
  });

  it("clears a rejected control when a directory changes the selected target while reusing its DOM", async () => {
    const current = fixture(true); await choose(current.wrapper, "pointer");
    expect(current.selection.value.componentIndex).toBe(0);
    current.selection.value = { pageIndex: 0, componentIndex: 1 }; await nextTick();
    await choose(current.wrapper, "header");
    expect(current.selection.value.componentIndex).toBe(2);
    expect(current.events).toEqual(["commit:0", "select:2"]);
  });
});
