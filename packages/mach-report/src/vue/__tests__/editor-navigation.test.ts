// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createReportSource, createTableTemplate, type RenderPlan, type ReportCellAddress } from "../../index";
import ReportPreview from "../ReportPreview.vue";
import type { MachReportController } from "../controller";
import type { ReportEditingOptions } from "../editing";

const mounted: VueWrapper[] = [];
afterEach(() => {
  mounted.splice(0).forEach(wrapper => wrapper.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

type Preview = Required<Pick<MachReportController, "getPlan" | "focusCell" | "reload">>;
function locate(plan: RenderPlan, id: string, field: string): ReportCellAddress | undefined {
  for (const [pageIndex, page] of plan.pages.entries()) {
    for (const [componentIndex, component] of page.components.entries()) {
      const table = component.table;
      if (table?.role !== "body" || table.source?.rowKey !== id) continue;
      const columnIndex = table.columnKeys.indexOf(field);
      if (columnIndex >= 0) return { pageIndex, componentIndex, rowIndex: 0, columnIndex };
    }
  }
}
async function fixture(options: { rows?: string[]; saveBatch?: ReportEditingOptions["saveBatch"]; header?: boolean; revisionField?: string } = {}) {
  const rows = options.rows ?? ["001", "002", "003"];
  const template = createTableTemplate({
    layout: "wide",
    columns: [
      { field: "id", header: "ID" },
      { field: "qty", header: "Quantity", valueType: "number" },
      { field: "note", header: "Note" }
    ],
    listOptions: { rowKey: "id", revisionField: options.revisionField, header: options.header, rowVisibleWhen: { field: "qty", op: ">", value: 0 } }
  });
  const fetcher = createReportSource({ daily: { template, datasets: { detail: rows.map(id => ({ id, qty: 2, note: "row " + id })) } } });
  const wrapper = mount(ReportPreview, {
    attachTo: document.body,
    props: { reportId: "daily", fetcher, editable: options.saveBatch ? { saveBatch: options.saveBatch } : true, guardChanges: false }
  });
  mounted.push(wrapper);
  const report = wrapper.vm as unknown as Preview;
  await vi.waitFor(() => expect(wrapper.find("td[data-mr-row-index]").exists()).toBe(true));
  function cell(id: string, field: string) {
    const address = locate(report.getPlan()!, id, field)!;
    return wrapper.get<HTMLElement>(`[data-page="${address.pageIndex + 1}"] [data-mr-component-index="${address.componentIndex}"] td[data-mr-row-index="${address.rowIndex}"][data-mr-column-index="${address.columnIndex}"]`);
  }
  async function editor(id: string, field = "qty") {
    const address = locate(report.getPlan()!, id, field)!;
    expect(await report.focusCell(address)).toBe(true);
    await cell(id, field).trigger("dblclick");
    await vi.waitFor(() => expect(wrapper.find(".mrp-cell-editor").exists()).toBe(true));
    const input = wrapper.get<HTMLInputElement>(".mrp-cell-editor");
    expect(document.activeElement).toBe(input.element);
    return input;
  }
  return { wrapper, report, cell, editor };
}

describe("keyboard navigation after committing a source-backed cell", () => {
  it("reports a revision binding that aliases the business key before calling the host save", async () => {
    const saveBatch = vi.fn(async () => ({ revision: "r2" }));
    const { wrapper, cell, editor } = await fixture({ saveBatch, revisionField: "id" });
    const input = await editor("001");
    await input.setValue("7");
    await input.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(wrapper.emitted("error")?.at(-1)?.[0]).toContain("rowKey 和 revisionField"));
    expect(saveBatch).not.toHaveBeenCalled();
    expect(cell("001", "qty").text()).toContain("2");
    expect(document.activeElement).toBe(input.element);
    expect(input.element.value).toBe("7");
  });

  it.each([
    { key: "Tab", shiftKey: false, editing: "001", next: "002", field: "id" },
    { key: "Tab", shiftKey: true, editing: "002", next: "001", field: "note" },
    { key: "Enter", shiftKey: false, editing: "001", next: "002", field: "qty" },
  ])("moves $key to $next/$field when row $editing becomes hidden", async ({ key, shiftKey, editing, next, field }) => {
    const { wrapper, report, cell, editor } = await fixture();
    const input = await editor(editing);
    await input.setValue("0");
    await input.trigger("keydown", { key, shiftKey });
    await vi.waitFor(() => {
      expect(wrapper.find(".mrp-cell-editor").exists()).toBe(false);
      expect(locate(report.getPlan()!, editing, "qty")).toBeUndefined();
      expect(document.activeElement).toBe(cell(next, field).element);
    });
  });

  it("uses the current logical cell as its origin when the edited row stays visible", async () => {
    const { cell, editor } = await fixture();
    const input = await editor("001");
    await input.setValue("4");
    await input.trigger("keydown", { key: "Tab" });
    await vi.waitFor(() => expect(document.activeElement).toBe(cell("001", "note").element));
    expect(cell("001", "qty").text()).toBe("4");
  });

  it.each([false, true])("leaves the grid in document tab order at an actual boundary (backwards=%s)", async backwards => {
    const { wrapper, editor } = await fixture({ rows: ["001"], header: false });
    // Happy DOM has no layout. The ordered controls represent visible document controls.
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
    const viewport = wrapper.get<HTMLElement>(".mrp-body").element;
    const before = document.createElement("button"), after = document.createElement("button");
    const disabled = document.createElement("button"); disabled.disabled = true;
    viewport.before(before);
    viewport.after(disabled, after);
    const input = await editor("001", backwards ? "id" : "note");
    if (!backwards) await input.setValue("last update");
    await input.trigger("keydown", { key: "Tab", shiftKey: backwards });
    await vi.waitFor(() => expect(document.activeElement).toBe(backwards ? before : after));
  });

  it("restores the viewport when Enter removes the only data row", async () => {
    const { wrapper, editor } = await fixture({ rows: ["001"] });
    const input = await editor("001");
    await input.setValue("0");
    await input.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(document.activeElement).toBe(wrapper.get(".mrp-body").element));
  });

  it("keeps the editor and input focus after rejection", async () => {
    const saveBatch = vi.fn(async () => { throw new Error("Save rejected"); });
    const { wrapper, editor } = await fixture({ saveBatch });
    const input = await editor("001");
    await input.setValue("0");
    await input.trigger("keydown", { key: "Tab" });
    await vi.waitFor(() => expect(wrapper.get(".mrp-cell-editor-hint").text()).toBe("Save rejected"));
    expect(document.activeElement).toBe(input.element);
    expect(input.element.value).toBe("0");
  });

  it("returns focus to the original cell on Escape without saving", async () => {
    const saveBatch = vi.fn();
    const { wrapper, cell, editor } = await fixture({ saveBatch });
    const input = await editor("001");
    await input.setValue("0");
    await input.trigger("keydown", { key: "Escape" });
    expect(wrapper.find(".mrp-cell-editor").exists()).toBe(false);
    expect(document.activeElement).toBe(cell("001", "qty").element);
    expect(cell("001", "qty").text()).toBe("2");
    expect(saveBatch).not.toHaveBeenCalled();
  });

  it("does not steal focus moved by the reader during a slow save", async () => {
    let finish!: () => void;
    const saveBatch = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const { wrapper, report, editor } = await fixture({ saveBatch });
    const outside = document.body.appendChild(document.createElement("button"));
    const input = await editor("001");
    await input.setValue("0");
    await input.trigger("keydown", { key: "Tab" });
    await vi.waitFor(() => expect(saveBatch).toHaveBeenCalledOnce());
    outside.focus();
    finish();
    await vi.waitFor(() => {
      expect(wrapper.find(".mrp-cell-editor").exists()).toBe(false);
      expect(locate(report.getPlan()!, "001", "qty")).toBeUndefined();
    });
    expect(document.activeElement).toBe(outside);
  });

  it("does not navigate on a keyboard save resolved after the report reloads", async () => {
    let finish!: () => void;
    const saveBatch = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const { wrapper, report, cell, editor } = await fixture({ saveBatch });
    const input = await editor("001");
    await input.setValue("0");
    await input.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(saveBatch).toHaveBeenCalledOnce());
    await report.reload();
    const viewport = wrapper.get<HTMLElement>(".mrp-body").element;
    viewport.focus();
    finish();
    await vi.waitFor(() => expect(cell("001", "qty").text()).toBe("2"));
    expect(document.activeElement).toBe(viewport);
  });
});
