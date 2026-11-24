// @vitest-environment node
import { describe, expect, it } from "vitest";
import { countTemplatePages, paginateTemplate, paginateTemplateAsync, paginateTemplatePages, type DatasetRows, type ListComponent, type ReportTemplate } from "../layout/paginate";
import type { PlanComponent } from "../schema/render-plan";

function list(patch: Partial<ListComponent> = {}): ListComponent {
  return { kind: "list", id: "detail", dataset: "detail", leftMm: 2, topMm: 8, widthMm: 90, rowHeightMm: 5,
    columns: [{ field: "id", header: "ID", widthMm: 45 }, { field: "value", header: "Value", widthMm: 45 }], ...patch };
}
function template(component = list(), flow = false): ReportTemplate {
  return { pages: [{ widthMm: 100, heightMm: 100_000, components: [
    { kind: "text", leftMm: 2, topMm: 1, widthMm: 90, heightMm: 5, text: "{page}/{totalPages}" }, component
  ], ...(flow ? { flow: { bands: [{ componentIds: [component.id!], topMm: 8, heightMm: 5 }] } } : {}) }] };
}
const rows = Array.from({ length: 400 }, (_, index) => ({ id: `000${index}`, value: index % 3 ? index : 0, group: String(index % 3) }));

describe("cooperative work inside one layout page", () => {
  it("keeps public page iteration and counts free of internal work markers, including total anchors", async () => {
    const source = template(), datasets = { detail: rows };
    const synchronous = paginateTemplate(source, datasets, { maxPages: 1, maxCells: 1000 });
    expect(synchronous.plan.pages).toHaveLength(1);
    expect(synchronous.plan.pages[0]!.components.at(-1)!.text).toBe("1/1");
    expect(countTemplatePages(source, datasets)).toBe(1);
    expect([...paginateTemplatePages(source, datasets)]).toEqual(synchronous.plan.pages);
    expect(await paginateTemplateAsync(source, datasets, { maxPages: 1, maxCells: 1000 })).toEqual(synchronous);
  });

  it.each([false, true])("preserves grouped headers, summaries and source cells on a large %s flow page", async flow => {
    const source = template(list({ rowKey: "id", groups: [{ field: "group", subtotal: ["value"], repeatHeader: true }], grandTotal: { fields: ["value"] } }), flow);
    const expected = paginateTemplate(source, { detail: rows });
    expect(await paginateTemplateAsync(source, { detail: rows })).toEqual(expected);
    expect(expected.plan.pages).toHaveLength(1);
    expect(expected.plan.pages[0]!.components.some(component => component.table?.source?.rowKey === "0000")).toBe(true);
    expect(expected.plan.pages[0]!.components.filter(component => component.table?.role === "grand-total")).toHaveLength(1);
  });

  it("preserves master/detail layout and raw cell values without exposing work markers", async () => {
    const source = template(list({ rowKey: "id", detail: { dataset: "children", parentKey: "id", foreignKey: "parent", rowKey: "child", columns: [{ field: "value", header: "Child value", widthMm: 90 }], label: "Children" } }));
    const datasets = { detail: rows.slice(0, 2), children: Array.from({ length: 500 }, (_, index) => ({ parent: rows[index % 2]!.id, child: String(index), value: index % 3 ? null : 0 })) };
    const expected = paginateTemplate(source, datasets);
    expect(await paginateTemplateAsync(source, datasets)).toEqual(expected);
    expect([...paginateTemplatePages(source, datasets)]).toEqual(expected.plan.pages);
    expect(countTemplatePages(source, datasets)).toBe(1);
  });

  it.each(["rows", "details", "static", "flow"] as const)("allows a timer to cancel %s before constructing the complete giant page", async kind => {
    const size = 4000;
    let read = 0;
    const input = Array.from({ length: size }, (_, index) => ({ id: String(index), parent: "one", get value() { read++; return index; } }));
    let source: ReportTemplate, datasets: DatasetRows;
    if (kind === "rows") { source = template(); datasets = { detail: input }; }
    else if (kind === "details") {
      source = template(list({ detail: { dataset: "children", parentKey: "id", foreignKey: "parent", columns: [{ field: "value", header: "Value", widthMm: 90 }] } }));
      datasets = { detail: [{ id: "one", value: 0 }], children: input };
    } else {
      const components: PlanComponent[] = Array.from({ length: size }, (_, index) => {
        let inspected = false;
        return { kind: "rect", nid: `item-${index}`, leftMm: 1, topMm: index * 2, widthMm: 1, heightMm: 1,
          // The first read is the existing synchronous template-binding guard.
          get chartBinding() { if (inspected) read++; inspected = true; return undefined; } };
      });
      source = { pages: [{ widthMm: 100, heightMm: 100_000, components, ...(kind === "flow" ? { flow: { bands: components.map((component, index) => ({ componentIds: [component.nid!], topMm: index * 2, heightMm: 1 })) } } : {}) }] };
      datasets = {};
    }
    const controller = new AbortController();
    let readAtCancellation = -1;
    const timer = setTimeout(() => { readAtCancellation = read; controller.abort("superseded"); }, 0);
    try {
      await expect(paginateTemplateAsync(source, datasets, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
      expect(readAtCancellation).toBeGreaterThanOrEqual(0);
      expect(readAtCancellation).toBeLessThan(size);
      expect(read).toBe(readAtCancellation);
    } finally { clearTimeout(timer); }
  });

  it.each([{ maxPages: 1 }, { maxCells: 20 }])("retains synchronous budget errors after cooperative boundaries: %j", async budget => {
    const source = template(); source.pages[0]!.heightMm = 90;
    let failure: unknown;
    try { paginateTemplate(source, { detail: rows }, budget); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(Error);
    await expect(paginateTemplateAsync(source, { detail: rows }, budget)).rejects.toMatchObject({ name: (failure as Error).name, message: (failure as Error).message });
  });
});
