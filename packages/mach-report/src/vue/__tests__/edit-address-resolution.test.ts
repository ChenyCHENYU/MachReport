// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { effectScope, shallowRef } from "vue";
import { createTableTemplate, createReportSource, createReportCellEditBatch, getReportEditSession, renderPage, type PlanComponent, type RenderPlan, type ReportCellEdit } from "../../index";
import * as geometry from "../../render/grid-geometry";
import { createEditAddressResolver } from "../composables/edit-recalculation";
import { useCellSelection } from "../composables/useCellSelection";

it("prefers the original mirror for navigation while marking every visible source mirror", async () => {
  const template = createTableTemplate({ layout: "wide", columns: [{ field: "id", header: "ID" }, { field: "qty", header: "Qty" }], listOptions: { rowKey: "id" } });
  const spec = { template, sourceScope: "mirror", datasets: { detail: [{ id: "001", qty: 2 }] } }, source = createReportSource({ A: spec, B: spec });
  const initial = await source({ reportIds: ["A", "B"], params: {} });
  const address = { pageIndex: 0, componentIndex: 1, rowIndex: 0, columnIndex: 1 };
  const batch = createReportCellEditBatch(initial, [{ address, value: 5 }], "mirror");
  const next = (await getReportEditSession(initial)!.prepare(initial, batch)).commit();
  const locate = createEditAddressResolver(next);
  expect(locate(batch.edits[0]!)).toEqual(address);
  expect(locate.all(batch.edits[0]!).map((target) => target.pageIndex)).toEqual([0, 1]);
  const root = document.createElement("div"); document.body.append(root);
  next.pages.forEach((page, index) => { const holder = document.createElement("div"); holder.className = "mrp-page-holder"; holder.dataset.page = String(index + 1); holder.append(renderPage(page, 96, {}, document)); root.append(holder); });
  const scope = effectScope();
  try {
    const selection = scope.run(() => useCellSelection({ plan: shallowRef<RenderPlan | null>(next), root: shallowRef(root), enabled: () => true, busy: () => false, differences: () => batch.edits, gotoPage: vi.fn(), edit: vi.fn(), apply: vi.fn(), undo: vi.fn(), redo: vi.fn(), error: vi.fn() }))!;
    selection.refresh(); expect(root.querySelectorAll(".mrp-cell-modified")).toHaveLength(2);
  } finally { scope.stop(); root.remove(); }
});

it("resolves inherited rows without preparing off-target grids and preserves explicit merged mirror order", () => {
  const inherited = (rowKey: string | number, scope = "plant"): PlanComponent => ({
    kind: "rect", leftMm: 0, topMm: 0, widthMm: 60, heightMm: 8,
    table: { id: "details", role: "body", rowIndex: 0, columnKeys: ["name", "qty"], source: { sourceScope: scope, datasetId: "detail", rowKey } },
    grid: { colWidthsMm: [30, 30], cells: [[{ text: "name" }, { value: 2 }]] }
  });
  const explicit: PlanComponent = {
    kind: "rect", leftMm: 0, topMm: 0, widthMm: 60, heightMm: 8,
    table: { id: "mirror", role: "body", rowIndex: 0, columnKeys: ["label", "description", "value"] },
    grid: { colWidthsMm: [20, 20, 20], cells: [[{ text: "wide", colSpan: 2 }, { value: 2, editable: false, source: { sourceScope: "plant", datasetId: "detail", rowKey: 499, field: "qty" } }]] }
  };
  const components = Array.from({ length: 500 }, (_, index) => inherited(index));
  components.push(inherited("499"), inherited(499, "different-plant"));
  const plan: RenderPlan = { schemaVersion: "fixture", pages: [
    { pageWidthMm: 100, pageHeightMm: 100, components: [explicit] },
    { pageWidthMm: 100, pageHeightMm: 100, components }
  ] };
  const edit: ReportCellEdit = {
    address: { pageIndex: 1, componentIndex: 499, rowIndex: 0, columnIndex: 1 },
    table: { id: "details", role: "body", rowIndex: 0, columnKey: "qty" },
    source: { sourceScope: "plant", datasetId: "detail", rowKey: 499, field: "qty" },
    value: 5, previousValue: 2, text: "5", previousText: "2"
  };
  const measured = vi.spyOn(geometry, "resolveGridLayout");
  try {
    const locate = createEditAddressResolver(plan);
    expect(locate(edit)).toEqual(edit.address);
    expect(locate.all(edit)).toEqual([{ pageIndex: 0, componentIndex: 0, rowIndex: 0, columnIndex: 2 }, edit.address]);
    expect(measured).toHaveBeenCalledTimes(2);
  } finally { measured.mockRestore(); }
});

describe("legacy physical address fallback", () => {
  it("keeps a manually supplied address when no source or logical table identity was declared", () => {
    const address = { pageIndex: 0, componentIndex: 0, rowIndex: 0, columnIndex: 0 };
    const plan: RenderPlan = { schemaVersion: "legacy", pages: [{ pageWidthMm: 100, pageHeightMm: 100, components: [{ kind: "rect", leftMm: 0, topMm: 0, widthMm: 50, heightMm: 10, table: { id: "legacy", role: "body", rowIndex: 0, columnKeys: ["qty"] }, grid: { cells: [[{ value: 2, text: "2" }]] } }] }] };
    const edit: ReportCellEdit = { address, value: 2, text: "2", previousValue: 1, previousText: "1" };
    expect(createEditAddressResolver(plan)(edit)).toEqual(address);
  });
});
