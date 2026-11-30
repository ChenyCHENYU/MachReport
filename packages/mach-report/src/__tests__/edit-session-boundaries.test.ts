// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createTableTemplate } from "../builder/table-template";
import { createReportEditSession, registerReportEditSession } from "../editing/session";
import { createReportCellEditBatch } from "../editing/batch";
import { getReportCellContext } from "../editing/context";
import type { ReportEditSessionPart } from "../editing/session-data";
import { paginateTemplate } from "../layout/paginate";
import type { RenderPlan } from "../schema/render-plan";
function context(plan: RenderPlan, columnIndex = 0, pageIndex = 0) {
  const componentIndex = plan.pages[pageIndex]!.components.findIndex(component => component.table?.role === "body");
  return getReportCellContext(plan, { pageIndex, componentIndex, rowIndex: 0, columnIndex })!;
}
it("preserves returned revision metadata without template revision fields", async () => {
  const session = createReportEditSession({ template: createTableTemplate({ columns: [{ field: "qty", header: "Qty", valueType: "number" }], listOptions: { rowKey: "id" } }), datasets: { detail: [{ id: "001", qty: 2 }] } });
  const change = (plan: RenderPlan, value: number) => createReportCellEditBatch(plan, [{ address: context(plan).address, value }], "x");
  const first = (await session.prepare(session.plan, change(session.plan, 5))).commit({ revision: "2", sourceToken: "t2" });
  expect(context(first).source).toMatchObject({ revision: "2", sourceToken: "t2" });
  const second = (await session.prepare(first, change(first, 6))).commit();
  expect(context(second).source).toMatchObject({ revision: "2", sourceToken: "t2" });
});
it("does not silently lose existing nonenumerable fields on the first unrelated edit", async () => {
  const row = { id: "001", qty: 2 };
  Object.defineProperty(row, "price", { value: 10, enumerable: false, writable: true });
  expect(() => createReportEditSession({ template: createTableTemplate({ columns: [{ field: "qty", header: "Qty", valueType: "number" }, { field: "price", header: "Price", valueType: "number" }], listOptions: { rowKey: "id" } }), datasets: { detail: [row] } })).toThrow("conflict");
});

it.each([
  [{ rowKey: "id", revisionField: "id" }, "rowKey 和 revisionField"],
  [{ rowKey: "id", sourceTokenField: "id" }, "rowKey 和 sourceTokenField"],
  [{ rowKey: "id", revisionField: "version", sourceTokenField: "version" }, "revisionField 和 sourceTokenField"]
] as const)("blocks conflated source fields %j before recalculation or persistence", async (listOptions, diagnostic) => {
  const columns = [{ field: "qty", header: "Qty", valueType: "number" as const }];
  const template = createTableTemplate({ columns, listOptions });
  template.pages.push(...createTableTemplate({ columns, dataset: "safe", listOptions: { rowKey: "id", revisionField: "version", sourceTokenField: "token" } }).pages);
  const datasets = { detail: [{ id: "001", qty: 2, version: "r1" }], safe: [{ id: "001", qty: 3, version: "r1", token: "t1" }] };
  const plan = paginateTemplate(template, datasets).plan;
  const rebuild = vi.fn(async (parts: readonly ReportEditSessionPart[]) => paginateTemplate(parts[0]!.template, parts[0]!.datasets).plan);
  const session = registerReportEditSession(plan, { parts: [{ template, datasets }], rebuild });
  const save = vi.fn(() => ({ revision: "r2", sourceToken: "t2" }));
  async function editAndSave(pageIndex: number) {
    const batch = createReportCellEditBatch(session.plan, [{ address: context(session.plan, 0, pageIndex).address, value: 9 }], `save-${pageIndex}`);
    const prepared = await session.prepare(session.plan, batch);
    return prepared.commit(save());
  }
  expect(context(plan).value).toBe(2);
  await expect(editAndSave(0)).rejects.toThrow(diagnostic);
  expect(session.plan).toBe(plan);
  expect(rebuild).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  const saved = await editAndSave(1);
  expect(context(saved, 0, 1)).toMatchObject({ value: 9, source: { rowKey: "001", revision: "r2", sourceToken: "t2" } });
  expect(save).toHaveBeenCalledTimes(1);
});

it("detects one list receipt overwriting another list's key in the same source dataset", async () => {
  const columns = [{ field: "qty", header: "Qty", valueType: "number" as const }];
  const template = createTableTemplate({ columns, listOptions: { rowKey: "id", revisionField: "version" } });
  template.pages.push(...createTableTemplate({ columns, listOptions: { rowKey: "version" } }).pages);
  const session = createReportEditSession({ template, datasets: { detail: [{ id: "001", version: "r1", qty: 2 }] } });
  const plan = session.plan;
  const batch = createReportCellEditBatch(plan, [{ address: context(plan).address, value: 5 }], "cross-binding");
  await expect(session.prepare(plan, batch)).rejects.toThrow(/revisionField 和 rowKey 均绑定到 "version"/);
  expect(session.plan).toBe(plan);
});
