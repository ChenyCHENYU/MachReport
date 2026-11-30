// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import {
  createReportSource, createTableTemplate, paginateTemplate, registerReportEditSession,
  type RenderPlan, type ReportFetchInput, type ReportEditSessionRegistration, type ReportProvider, type ReportSaveInput
} from "../../index";
import ReportPreview from "../ReportPreview.vue";
import type { MachReportController, MachReportState } from "../controller";
import { createProviderEditing } from "../provider-editing";

const mounted: VueWrapper[] = [];
afterEach(() => {
  mounted.splice(0).forEach(wrapper => wrapper.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

type Preview = Required<Pick<MachReportController, "reload" | "setParams" | "focusCell" | "pasteSelection" | "getPlan" | "getChanges" | "exportAs" | "undo">> & { state: MachReportState };
function cell(plan: RenderPlan, field: string) {
  const componentIndex = plan.pages[0]!.components.findIndex(component => component.table?.role === "body");
  const component = plan.pages[0]!.components[componentIndex]!;
  const columnIndex = component.table!.columnKeys.indexOf(field);
  return { address: { pageIndex: 0, componentIndex, rowIndex: 0, columnIndex }, value: component.grid!.cells[0]![columnIndex]!.value };
}
async function fixture(options: { projectReceipt?(): void | Promise<void>; canEdit?(): boolean; afterSave?(): void; providerMetadata?: boolean; unversioned?: boolean } = {}) {
  const original = { id: "001", note: "original", revision: "r1", sourceToken: "t1" };
  let backend = original;
  const template = createTableTemplate({
    layout: "wide",
    columns: [{ field: "note", header: "Note" }, { field: "revision", header: "Revision", editable: false }],
    listOptions: { rowKey: "id", revisionField: options.unversioned ? undefined : "revision" }
  });
  const snapshot = (detail = [backend]): RenderPlan => {
    const datasets = { detail };
    const plan = paginateTemplate(template, datasets).plan;
    const rebuild: ReportEditSessionRegistration["rebuild"] = async parts => {
      const rows = parts[0]!.datasets.detail!;
      if (rows[0]?.revision === "r2") await options.projectReceipt?.();
      return paginateTemplate(template, parts[0]!.datasets).plan;
    };
    registerReportEditSession(plan, { parts: [{ template, datasets }], rebuild });
    return plan;
  };
  const first = snapshot();
  let read: "fresh" | "cached" | "failed" | "old-data" | "moved-old-data" | "old-provider-token" | "advanced" = "cached";
  const load = vi.fn(async (request: ReportFetchInput) => {
    if (read === "failed") throw new Error("Unable to reread");
    const row = read === "old-data" || read === "moved-old-data" ? original : read === "advanced" ? { ...backend, note: "changed again", revision: "r-later" } : backend;
    const detail = read === "moved-old-data" ? [{ ...row, id: "002" }, row] : [row];
    if (options.providerMetadata) {
      const version = read === "cached" ? original : row;
      request.onQueryResult?.("daily", { datasets: { detail }, revision: version.revision, sourceToken: read === "old-provider-token" ? original.sourceToken : version.sourceToken }, 0);
    }
    return read === "cached" ? first : snapshot(detail);
  });
  const save = vi.fn(async () => {
    backend = { ...backend, note: "accepted", revision: "r2", sourceToken: "t2" };
    options.afterSave?.();
    return options.unversioned ? undefined : { revision: "r2", sourceToken: "t2" };
  });
  const wrapper = mount(ReportPreview, { attachTo: document.body, props: {
    reportId: "daily", params: { plant: "A" }, fetcher: load, editable: { saveBatch: save, canEdit: options.canEdit }, autoLoad: false
  } });
  mounted.push(wrapper);
  const report = wrapper.vm as unknown as Preview;
  await report.reload();
  const note = () => cell(report.getPlan()!, "note");
  async function focusNote() { expect(await report.focusCell(note().address)).toBe(true); }
  async function edit(): Promise<boolean> { await focusNote(); return report.pasteSelection("accepted"); }
  return { wrapper, report, load, save, first, note, focusNote, edit, setRead: (next: typeof read) => { read = next; } };
}

describe("saved edits with an unavailable local receipt preview", () => {
  it("blocks stale writes and outputs, retaining a read-only recovery through failures and reused snapshots", async () => {
    const projectReceipt = vi.fn(() => { throw new Error("Receipt layout unavailable"); });
    const { wrapper, report, load, save, first, note, focusNote, setRead } = await fixture({ projectReceipt });
    await focusNote();
    await wrapper.get(".mrp-cell-focus").trigger("keydown", { key: "F2" });
    const input = wrapper.get<HTMLInputElement>(".mrp-cell-editor");
    await input.setValue("accepted");
    await input.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(wrapper.get(".mrp-stale-snapshot").text()).toContain("修改已保存"));
    expect(projectReceipt).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledOnce();
    expect(report.getPlan()).toEqual(first);
    expect(note().value).toBe("original");
    expect(report.state).toMatchObject({ stale: true, canUndo: false, canExport: false, canPrint: false, pendingLocalChanges: false, saving: false });
    expect(wrapper.find(".mrp-cell-editor").exists()).toBe(false);
    expect(wrapper.emitted("cell-edit")).toBeUndefined();
    expect(await report.pasteSelection("accepted")).toBe(false);
    expect(await report.undo()).toBe(false);
    await report.exportAs("html");
    expect(save).toHaveBeenCalledOnce();

    await report.setParams({ plant: "B" }, { reload: false });
    const reread = () => wrapper.get(".mrp-stale-snapshot button").trigger("click");
    setRead("failed");
    await reread();
    await vi.waitFor(() => expect(wrapper.get(".mrp-stale-snapshot").text()).toContain("Unable to reread"));
    expect(report.state.stale).toBe(true);
    expect(report.getPlan()).toEqual(first);
    expect(load.mock.calls.at(-1)?.[0].params).toEqual({ plant: "A" });
    setRead("cached");
    await reread();
    await vi.waitFor(() => expect(wrapper.get(".mrp-stale-snapshot").text()).toContain("旧预览"));
    expect(report.state.stale).toBe(true);

    await report.reload();
    expect(report.getPlan()).toEqual(first);
    expect(report.state.stale).toBe(true);
    setRead("fresh");
    await reread();
    await vi.waitFor(() => expect(report.state.stale).toBe(false));
    expect(report.state).toMatchObject({ canExport: true, error: null, pendingLocalChanges: false });
    expect(note().value).toBe("accepted");
    expect(cell(report.getPlan()!, "revision").value).toBe("r2");
    expect(save).toHaveBeenCalledOnce();
  });

  it.each(["save", "projection"])("requires a read-only refresh when permission changes at %s after acknowledgement", async (at) => {
    let allowed = true;
    const block = () => { allowed = false; };
    const { wrapper, report, save, first, edit } = await fixture({
      canEdit: () => allowed,
      ...(at === "save" ? { afterSave: block } : { projectReceipt: block })
    });
    expect(await edit()).toBe(false);
    expect(save).toHaveBeenCalledOnce();
    expect(report.getPlan()).toEqual(first);
    expect(report.state.stale).toBe(true);
    expect(wrapper.get(".mrp-stale-snapshot").text()).toContain("修改已保存");
    allowed = true;
    expect(await edit()).toBe(false);
    expect(save).toHaveBeenCalledOnce();
  });

  it.each(["banner", "reload"])("rejects a regenerated old snapshot through %s before accepting an independently advanced revision", async using => {
    const { wrapper, report, load, save, first, edit, setRead } = await fixture({ projectReceipt() { throw new Error("Receipt layout unavailable"); } });
    expect(await edit()).toBe(false);
    setRead(using === "banner" ? "old-data" : "moved-old-data");
    if (using === "banner") await wrapper.get(".mrp-stale-snapshot button").trigger("click");
    else await report.reload();
    await vi.waitFor(() => expect(wrapper.get(".mrp-stale-snapshot").text()).toContain("旧预览"));
    expect(await load.mock.results.at(-1)!.value).not.toBe(first);
    expect(report.getPlan()).toEqual(first);
    expect(report.state).toMatchObject({ stale: true, canExport: false, canPrint: false });
    expect(await edit()).toBe(false);
    expect(save).toHaveBeenCalledOnce();
    setRead("advanced");
    await report.reload();
    expect(report.state).toMatchObject({ stale: false, canExport: true, canPrint: true });
    expect(cell(report.getPlan()!, "revision").value).toBe("r-later");
  });

  it("rejects a known old Provider token even when some of the freshly read data has already advanced", async () => {
    const { wrapper, report, save, note, edit, setRead } = await fixture({ providerMetadata: true, projectReceipt() { throw new Error("Receipt layout unavailable"); } });
    expect(await edit()).toBe(false);
    setRead("old-provider-token");
    await report.reload();
    expect(wrapper.get(".mrp-stale-snapshot").text()).toContain("旧预览");
    expect(note().value).toBe("original");
    expect(report.state.canExport).toBe(false);
    setRead("fresh");
    await report.reload();
    expect(note().value).toBe("accepted");
    expect(report.state.canExport).toBe(true);
    expect(save).toHaveBeenCalledOnce();
  });

  it("checks the actual pre-save Provider version after a previous local publish", async () => {
    const revisions = ["r1", "r2", "r3"], tokens = ["t1", "t2", "t3"], notes = ["original", "first write", "second write"];
    let stored = 0, served = 0, allowed = true, newerRow = false;
    const save = vi.fn(async (_request: ReportSaveInput) => {
      stored++;
      if (stored === 2) allowed = false;
      return { revision: revisions[stored]!, sourceToken: tokens[stored]! };
    });
    const provider: ReportProvider = { save, query: () => ({
      datasets: { detail: [{ id: "001", note: notes[newerRow ? stored : served] }] }, revision: revisions[served], sourceToken: tokens[served]
    }) };
    const template = createTableTemplate({ layout: "wide", columns: [{ field: "note", header: "Note" }], listOptions: { rowKey: "id" } });
    const wrapper = mount(ReportPreview, { attachTo: document.body, props: {
      autoLoad: false, reportId: "daily", params: { plant: "A" }, fetcher: createReportSource({ daily: { template, provider } }),
      editable: createProviderEditing(provider, { canEdit: () => allowed })
    } });
    mounted.push(wrapper);
    const report = wrapper.vm as unknown as Preview;
    const note = () => cell(report.getPlan()!, "note");
    await report.reload();
    expect(await report.focusCell(note().address)).toBe(true);
    expect(await report.pasteSelection(notes[1]!)).toBe(true);
    expect(note().value).toBe(notes[1]);
    expect(await report.focusCell(note().address)).toBe(true);
    expect(await report.pasteSelection(notes[2]!)).toBe(false);
    expect(save.mock.calls[1]![0]).toMatchObject({ expectedRevision: "r2", sourceToken: "t2" });
    await report.reload();
    expect(report.state).toMatchObject({ stale: true, canExport: false });
    served = 1;
    await report.reload();
    expect(report.state).toMatchObject({ stale: true, canExport: false });
    expect(note().value).toBe(notes[1]);
    newerRow = true;
    await report.reload();
    expect(report.state).toMatchObject({ stale: true, canExport: false });
    expect(note().value).toBe(notes[1]);
    served = 2;
    await report.reload();
    expect(report.state).toMatchObject({ stale: false, canExport: true });
    expect(note().value).toBe(notes[2]);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("uses source values for legacy saves and accepts a different query independently", async () => {
    let allowed = true;
    const { report, wrapper, save, first, edit, setRead } = await fixture({ unversioned: true, canEdit: () => allowed, afterSave: () => { allowed = false; } });
    expect(await edit()).toBe(false);
    setRead("old-data");
    await report.reload();
    expect(wrapper.get(".mrp-stale-snapshot").text()).toContain("旧预览");
    expect(report.state.canExport).toBe(false);
    await report.setParams({ plant: "B" }, { reload: false });
    await report.reload();
    expect(report.getPlan()).toEqual(first);
    expect(report.state).toMatchObject({ stale: false, canExport: true });
    expect(save).toHaveBeenCalledOnce();
  });

  it("does not let a slow receipt projection publish over a replacement query", async () => {
    let release!: () => void;
    const projectReceipt = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const { wrapper, report, save, edit, setRead } = await fixture({ projectReceipt });
    const old = edit();
    await vi.waitFor(() => expect(projectReceipt).toHaveBeenCalledOnce());
    setRead("fresh");
    await report.reload();
    const replacement = report.getPlan();
    release();
    expect(await old).toBe(false);
    expect(report.getPlan()).toEqual(replacement);
    expect(report.state.stale).toBe(false);
    expect(report.getChanges()).toEqual([]);
    expect(wrapper.emitted("cell-edit")).toBeUndefined();
    expect(save).toHaveBeenCalledOnce();
  });
});
