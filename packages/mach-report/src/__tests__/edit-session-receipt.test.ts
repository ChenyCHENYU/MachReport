// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createTableTemplate } from "../builder/table-template";
import { createReportSource } from "../source/report-source";
import { createReportCellEditBatch } from "../editing/batch";
import { getReportCellContext } from "../editing/context";
import { createReportEditSession, getReportEditSession, registerReportEditSession } from "../editing/session";
import { paginateTemplate } from "../layout/paginate";
import { PaginatePageLimitError } from "../layout/pagination-errors";
import type { RenderPlan } from "../schema/render-plan";

const longRevision = "released-" + "2026".repeat(10);
function fixture() {
  const template = createTableTemplate({
    paper: { widthMm: 100, heightMm: 44 },
    margins: { marginLeftMm: 4, marginRightMm: 4, marginTopMm: 4, marginBottomMm: 4 },
    columns: [
      { field: "id", header: "ID", widthMm: 22 },
      { field: "note", header: "Note", widthMm: 38 },
      { field: "revision", header: "Rev", widthMm: 24, editable: true }
    ],
    listOptions: { rowKey: "id", revisionField: "revision", sourceTokenField: "token", rowHeightMm: 8 }
  });
  return { template, datasets: { detail: [{ id: "A", note: "alpha", revision: "r1", token: "t1" }, { id: "B", note: "beta", revision: "r1", token: "t1" }] } };
}
function cell(plan: RenderPlan, row: string, field: string) {
  for (const [pageIndex, page] of plan.pages.entries()) {
    for (const [componentIndex, component] of page.components.entries()) {
      if (component.table?.role !== "body" || component.table.source?.rowKey !== row) continue;
      const columnIndex = component.table.columnKeys.indexOf(field);
      if (columnIndex >= 0) return getReportCellContext(plan, { pageIndex, componentIndex, rowIndex: 0, columnIndex })!;
    }
  }
  throw new Error(`Missing ${row}.${field}`);
}
function editNote(plan: RenderPlan) {
  return createReportCellEditBatch(plan, [{ address: cell(plan, "A", "note").address, value: "changed" }], "receipt-edit");
}

describe("accepted edit receipts and rendered layout", () => {
  it("uses the ordinary synchronous API to lay out a longer displayed revision and keeps receipt fields read-only", async () => {
    const spec = fixture(), session = createReportEditSession(spec), initial = session.plan;
    const batch = editNote(initial), prepared = await session.prepare(initial, batch);
    expect(cell(prepared.plan, "B", "revision").value).toBe("r1");
    const committed = prepared.commit({ revision: longRevision, sourceToken: "receipt-only-token" });
    expect(committed.pages.length).toBeGreaterThan(initial.pages.length);
    expect(cell(committed, "A", "note").value).toBe("changed");
    expect(cell(committed, "B", "revision")).toMatchObject({ value: longRevision, editable: false, source: { revision: longRevision, sourceToken: "receipt-only-token" } });
    expect(committed.pages.flatMap(page => page.components).flatMap(component => component.grid?.cells.flat().map(value => value?.text) ?? [])).not.toContain("receipt-only-token");
    expect(spec.datasets.detail[1]!.revision).toBe("r1");
    const undo = await session.prepareHistory(committed, batch.edits, "previousValue", "receipt-undo");
    expect(undo.batch.edits[0]?.source).toMatchObject({ revision: longRevision, sourceToken: "receipt-only-token" });
    const restored = await undo.prepared.commitAsync!({ revision: "r3" });
    expect(cell(restored, "A", "note").value).toBe("alpha");
    expect(cell(restored, "B", "revision")).toMatchObject({ value: "r3", source: { revision: "r3", sourceToken: "receipt-only-token" } });
    expect(restored.pages.length).toBe(initial.pages.length);
  });

  it("runs receipt-dependent formatting and calculations even when the raw revision has no column", async () => {
    const template = createTableTemplate({
      columns: [{ field: "id", header: "ID" }, { field: "note", header: "Note" }, { field: "derived", header: "Derived", format: { kind: "number", digits: 1 } }],
      listOptions: { rowKey: "id", revisionField: "version", computed: [{ field: "derived", expression: { op: "multiply", args: [{ field: "version" }, { value: 2 }] } }] }
    });
    const session = createReportEditSession({ template, datasets: { detail: [{ id: "A", note: "alpha", version: 1 }] } });
    const plan = session.plan, prepared = await session.prepare(plan, editNote(plan));
    const saved = await prepared.commitAsync!({ revision: 0 });
    expect(cell(saved, "A", "derived").cell.text).toBe("0.0");
    expect(cell(saved, "A", "note").source?.revision).toBe(0);
  });

  it("replays scoped composed reports and rejects a receipt that would exceed the original pagination budget", async () => {
    const spec = fixture();
    const reports = { main: { ...spec, sourceScope: "shared" }, mirror: { ...spec, sourceScope: "shared" }, other: spec };
    const plan = await createReportSource(reports, { maxPages: 3 })({ reportIds: ["main", "mirror", "other"], params: {} });
    const session = getReportEditSession(plan)!;
    const prepared = await session.prepare(plan, editNote(plan));
    expect(() => prepared.commit({ revision: longRevision })).toThrow(PaginatePageLimitError);
    expect(session.plan).toBe(plan);
    const next = await prepared.commitAsync!({ revision: "r2" });
    const revisions = next.pages.map(page => page.components.find(component => component.table?.source?.rowKey === "B")?.grid?.cells[0]?.[2]?.value);
    expect(revisions).toEqual(["r2", "r2", "r1"]);
    expect(next.pages.map(page => page.meta?.reportScope)).toEqual(plan.pages.map(page => page.meta?.reportScope));
  });

  it.each(["abort", "supersede"] as const)("holds the publication fence across %s during asynchronous custom reflow", async action => {
    const { template, datasets } = fixture();
    const plan = paginateTemplate(template, datasets).plan;
    let resume!: () => void, started!: () => void;
    const suspended = new Promise<void>(resolve => { resume = resolve; });
    const reflowing = new Promise<void>(resolve => { started = resolve; });
    const session = registerReportEditSession(plan, {
      parts: [{ template, datasets }],
      rebuild: async ([part]) => {
        if (part!.datasets.detail![0]!.revision === "r2") { started(); await suspended; }
        return paginateTemplate(part!.template, part!.datasets).plan;
      }
    });
    const controller = new AbortController();
    const pending = await session.prepare(plan, editNote(plan), { signal: controller.signal });
    const other = await session.prepare(plan, editNote(plan));
    const publication = pending.commitAsync!({ revision: "r2" });
    await reflowing;
    expect(() => pending.commit()).toThrow("conflict");
    expect(session.plan).toBe(plan);
    if (action === "abort") controller.abort();
    const winner = action === "abort" ? plan : other.commit();
    resume();
    await expect(publication).rejects.toMatchObject(action === "abort" ? { name: "AbortError" } : { code: "conflict" });
    expect(session.plan).toBe(winner);
    expect(cell(winner, "B", "revision").value).toBe("r1");
  });
});
