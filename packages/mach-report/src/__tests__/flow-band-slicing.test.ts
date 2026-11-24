// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { countTemplatePages, paginateTemplate, paginateTemplateAsync, paginateTemplatePages, type ListComponent, type ReportTemplate } from "../layout/paginate";
import type { PlanComponent } from "../schema/render-plan";

function mixedBand(): ReportTemplate {
  const record: ListComponent = { kind: "list", id: "record", cardinality: "record", dataset: "record", rowKey: "id", header: false,
    leftMm: 0, topMm: 52, widthMm: 80, rowHeightMm: 8, paddingMm: 0,
    columns: [{ field: "id", header: "ID", widthMm: 40 }, { field: "value", header: "Value", widthMm: 40, editable: true }] };
  const repeated: PlanComponent[] = Array.from({ length: 96 }, (_, index) => ({ kind: "rect", nid: `decoration-${index}`, leftMm: index % 4, topMm: 50 + index % 8, widthMm: 1, heightMm: 1 }));
  const band: PlanComponent[] = [{ kind: "text", nid: "note", leftMm: 0, topMm: 50, widthMm: 80, heightMm: 3, text: "note" }, ...repeated];
  return { pages: [{ widthMm: 100, heightMm: 65, marginTopMm: 5, marginBottomMm: 5, components: [
    { kind: "text", nid: "anchor", leftMm: 0, topMm: 1, widthMm: 80, heightMm: 3, text: "{page}/{totalPages}" },
    { kind: "rect", nid: "before", leftMm: 0, topMm: 5, widthMm: 80, heightMm: 40 },
    ...band, record, { kind: "text", nid: "tail", leftMm: 0, topMm: 70, widthMm: 80, heightMm: 3, text: "tail" },
  ], flow: { bands: [
    { componentIds: ["before"], topMm: 5, heightMm: 40 },
    { componentIds: [...band.map(component => component.nid!), "record"], topMm: 50, heightMm: 16 },
    { componentIds: ["tail"], topMm: 70, heightMm: 3 },
  ] } }] };
}

describe("cooperative work within one flow band", () => {
  it.each(["measure", "place"] as const)("handles a timer cancellation during %s before processing the entire static band", async phase => {
    const size = 4000, controller = new AbortController();
    let processed = 0, processedAtCancellation = -1, timer: ReturnType<typeof setTimeout> | undefined;
    const observe = () => {
      if (++processed === 1) timer = setTimeout(() => { processedAtCancellation = processed; controller.abort("superseded"); }, 0);
    };
    const components: PlanComponent[] = Array.from({ length: size }, (_, index) => {
      let heightReads = 0, bindingRead = false;
      return { kind: "rect", nid: `static-${index}`, leftMm: 1, topMm: 5 + index * 2, widthMm: 1,
        // First height access belongs to the unchanged flow validation pass.
        get heightMm() { if (++heightReads === 2 && phase === "measure") observe(); return 1; },
        // The template binding guard reads this once before flow placement.
        get chartBinding() { if (bindingRead && phase === "place") observe(); bindingRead = true; return undefined; },
      };
    });
    const source: ReportTemplate = { pages: [{ widthMm: 100, heightMm: 100_000, components,
      flow: { bands: [{ componentIds: components.map(component => component.nid!), topMm: 5, heightMm: size * 2 }] },
    }] };
    try {
      let failure: unknown;
      try { await paginateTemplateAsync(source, {}, { signal: controller.signal }); } catch (error) { failure = error; }
      expect(failure).toMatchObject({ name: "AbortError" });
      expect(processedAtCancellation).toBeGreaterThan(0);
      expect(processedAtCancellation).toBeLessThan(size);
      expect(processed).toBe(processedAtCancellation);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(processed).toBe(processedAtCancellation);
    } finally { clearTimeout(timer); }
  });

  it.each([{ record: [] }, { record: [{ id: "0001", value: 0 }] }])("keeps a static band and single-record region together with %j", async ({ record }) => {
    const source = mixedBand(), data = { record };
    const synchronous = paginateTemplate(source, data);
    expect(synchronous.plan.pages).toHaveLength(2);
    expect(await paginateTemplateAsync(source, data)).toEqual(synchronous);
    expect([...paginateTemplatePages(source, data)]).toEqual(synchronous.plan.pages);
    expect(countTemplatePages(source, data)).toBe(2);
    const last = synchronous.plan.pages[1]!;
    expect(last.components.find(component => component.nid === "note")?.topMm).toBe(5);
    expect(last.components.find(component => component.table?.role === "body")?.topMm).toBe(7);
    expect(last.components.find(component => component.nid === "tail")?.topMm).toBe(25);
    expect(last.components.find(component => component.nid === "anchor")?.text).toBe("2/2");
    if (record.length) expect(last.components.find(component => component.table?.role === "body")?.grid?.cells[0]?.[1]?.value).toBe(0);
  });

  it.each([{ maxPages: 1 }, { maxCells: 1 }])("preserves budget failures for the complete band: %j", async options => {
    const source = mixedBand(), data = { record: [{ id: "0001", value: 0 }] };
    let failure: unknown;
    try { paginateTemplate(source, data, options); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(Error);
    await expect(paginateTemplateAsync(source, data, options)).rejects.toMatchObject({ name: (failure as Error).name, message: (failure as Error).message });
  });

  it("keeps synchronous callers free of scheduling and rejects an overheight static band", () => {
    const source = mixedBand(), data = { record: [{ id: "0001", value: 0 }] };
    const timer = vi.spyOn(globalThis, "setTimeout");
    try {
      paginateTemplate(source, data); countTemplatePages(source, data); expect([...paginateTemplatePages(source, data)]).toHaveLength(2);
      expect(timer).not.toHaveBeenCalled();
    } finally { timer.mockRestore(); }
    source.pages[0]!.flow!.bands = source.pages[0]!.flow!.bands.slice(0, 2);
    source.pages[0]!.components = source.pages[0]!.components.filter(component => component.kind === "list" || component.nid !== "tail");
    source.pages[0]!.flow!.bands[1]!.heightMm = 60;
    expect(() => paginateTemplate(source, data)).toThrow("单页");
  });
});
