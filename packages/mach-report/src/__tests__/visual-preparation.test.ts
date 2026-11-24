// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createColumnVisualResolvers } from "../layout/column-visual";
import { paginateTemplate, paginateTemplateAsync, type ListColumn, type ReportTemplate } from "../layout/paginate";
import type { GridCell } from "../schema/render-plan";

const column = (field: string, visual: ListColumn["visual"]): ListColumn => ({ field, header: field, widthMm: 10, visual });

it("shares a decimal domain across equivalent visual columns within one preparation", () => {
  const rows = Array.from({ length: 10_000 }, (_, index) => ({ metric: String(index) }));
  const columns = Array.from({ length: 8 }, (_, index) => column(`display-${index}`, { kind: index % 2 ? "dataBar" : "colorScale", field: "metric", numeric: "decimal" }));
  const originalNumber = Number, observed = vi.fn((value: unknown) => originalNumber(value));
  Object.setPrototypeOf(observed, originalNumber); vi.stubGlobal("Number", observed);
  let reads: number, resolvers: ReturnType<typeof createColumnVisualResolvers>;
  try { resolvers = createColumnVisualResolvers(columns, rows); reads = observed.mock.calls.length; }
  finally { vi.unstubAllGlobals(); }
  expect(reads).toBe(rows.length);
  expect(resolvers).toHaveLength(8);
  expect(resolvers.every(Boolean)).toBe(true);
});

it("cancels asynchronous visual preparation before the complete domain is scanned", async () => {
  const size = 20_000, controller = new AbortController();
  let reads = 0, atCancellation = -1, timer: ReturnType<typeof setTimeout> | undefined;
  const rows = Array.from({ length: size }, (_, index) => ({ get metric() {
    if (++reads === 1) timer = setTimeout(() => { atCancellation = reads; controller.abort("superseded"); }, 0);
    return index;
  } }));
  const template: ReportTemplate = { pages: [{ widthMm: 100, heightMm: 100_000, components: [{ kind: "list", dataset: "detail", leftMm: 0, topMm: 0, widthMm: 90, rowHeightMm: 2,
    columns: [column("display", { kind: "colorScale", field: "metric" })] }] }] };
  try {
    await expect(paginateTemplateAsync(template, { detail: rows }, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(atCancellation).toBeGreaterThan(0); expect(atCancellation).toBeLessThan(size);
    expect(reads).toBe(atCancellation);
    await new Promise(resolve => setTimeout(resolve, 0)); expect(reads).toBe(atCancellation);
  } finally { clearTimeout(timer); }
});

it("keeps synchronous and asynchronous visual output identical with grouping and zero values", async () => {
  const rows = Array.from({ length: 320 }, (_, index) => ({ id: `ID-${index}`, group: index % 2, metric: index % 9 ? index : 0 }));
  const columns = [column("id", undefined), column("metric", { kind: "colorScale", min: 20 }), column("metric", { kind: "dataBar", max: 100 })];
  const template: ReportTemplate = { pages: [{ widthMm: 100, heightMm: 50, components: [{ kind: "list", dataset: "detail", rowKey: "id", leftMm: 0, topMm: 0, widthMm: 90, rowHeightMm: 2, columns,
    groupBy: { field: "group", subtotal: ["metric"] }, grandTotal: { fields: ["metric"] } }] }] };
  expect(await paginateTemplateAsync(template, { detail: rows })).toEqual(paginateTemplate(template, { detail: rows }));
});

it("applies independent bounds and styles after sharing a raw domain, with numeric modes and fields isolated", () => {
  const rows = [{ metric: -10, other: 100 }, { metric: 0, other: 150 }, { metric: 20, other: 200 }, { metric: null, other: 125 }, { metric: "5", other: 175 }];
  const columns = [
    column("first", { kind: "colorScale", field: "metric", lowColor: "#000000", highColor: "#ffffff" }),
    column("second", { kind: "dataBar", field: "metric", min: 0 }),
    column("third", { kind: "colorScale", field: "metric", max: 10, lowColor: "#000000", highColor: "#ffffff" }),
    column("fourth", { kind: "dataBar", field: "metric", numeric: "decimal", min: 100 }),
    column("fifth", { kind: "colorScale", field: "metric", numeric: "decimal", max: -100 }),
    column("sixth", { kind: "colorScale", field: "other" }),
    column("bounded", { kind: "dataBar", field: "metric", min: -1, max: 1 }),
  ];
  const shared = createColumnVisualResolvers(columns, rows);
  const cells = (resolver: typeof shared[number]) => rows.map(row => { const cell: GridCell = { style: { bold: true } }; resolver?.apply(cell, row); return cell; });
  columns.forEach((value, index) => expect(cells(shared[index])).toEqual(cells(createColumnVisualResolvers([value], rows)[0])));
});

it.each([false, true])("keeps sequential observations for accessor and inherited fields (inherited=%s)", inherited => {
  let reads = 0;
  const source = { get metric() { return ++reads; } };
  const rows = [inherited ? Object.create(source) as Record<string, unknown> : source];
  const columns = [column("one", { kind: "colorScale", field: "metric", lowColor: "#000000", highColor: "#ffffff" }), column("two", { kind: "colorScale", field: "metric", lowColor: "#000000", highColor: "#ffffff" })];
  const resolvers = createColumnVisualResolvers(columns, rows);
  expect(reads).toBe(2);
  const cells: GridCell[] = [{}, {}];
  resolvers.forEach((resolver, index) => resolver!.apply(cells[index]!, { metric: 1.5 }));
  expect(cells.map(cell => cell.style?.backgroundColor)).toEqual(["#ffffff", "#000000"]);
});

it("does not reuse domains across accessor configuration that changes source data", () => {
  const rows = [{ metric: 0 }, { metric: 10 }];
  const columns = [column("one", { kind: "colorScale", field: "metric", lowColor: "#000000", highColor: "#ffffff" }),
    column("two", { kind: "colorScale", field: "metric", get lowColor() { rows[1]!.metric = 100; return "#000000"; }, highColor: "#ffffff" })];
  const resolvers = createColumnVisualResolvers(columns, rows), cells: GridCell[] = [{}, {}];
  resolvers.forEach((resolver, index) => resolver!.apply(cells[index]!, { metric: 10 }));
  expect(cells.map(cell => cell.style?.backgroundColor)).toEqual(["#ffffff", "#1a1a1a"]);
});

it("keeps number-only and explicit decimal-string domains separate", () => {
  const rows = [{ metric: "0" }, { metric: "100" }];
  const columns = [column("one", { kind: "dataBar", field: "metric" }), column("two", { kind: "dataBar", field: "metric", numeric: "number" }),
    column("three", { kind: "dataBar", field: "metric", numeric: "decimal" }), column("four", { kind: "colorScale", field: "metric", numeric: "decimal" })];
  const resolvers = createColumnVisualResolvers(columns, rows);
  expect(resolvers.slice(0, 2)).toEqual([undefined, undefined]);
  const cell: GridCell = {}; resolvers[2]!.apply(cell, rows[1]!);
  expect(cell.dataBar).toMatchObject({ start: 0, end: 1 }); expect(resolvers[3]).toBeDefined();
});

it("falls back to sequential reads when optional descriptor inspection is refused", () => {
  const deny = { getOwnPropertyDescriptor() { throw new Error("descriptor inspection refused"); } };
  for (const configuration of [false, true]) {
    const columns = [column("one", { kind: "dataBar", field: "metric" }), column("two", { kind: "colorScale", field: "metric" })];
    if (configuration) columns[1] = new Proxy(columns[1]!, deny);
    const rows = configuration ? [{ metric: 10 }] : [new Proxy({ metric: 10 }, deny)];
    const resolvers = createColumnVisualResolvers(columns, rows);
    expect(resolvers).toHaveLength(2); expect(resolvers.every(Boolean)).toBe(true);
    const cell: GridCell = {}; resolvers[0]!.apply(cell, { metric: 10 });
    expect(cell.dataBar).toMatchObject({ start: 0, end: 1 });
  }
});

it("rebuilds a domain after the same source array changes between preparations", () => {
  const rows = [{ metric: 0 }, { metric: 10 }];
  const columns = [column("one", { kind: "colorScale", field: "metric", lowColor: "#000000", highColor: "#ffffff" }), column("two", { kind: "dataBar", field: "metric" })];
  const before = createColumnVisualResolvers(columns, rows);
  rows[1]!.metric = 100;
  const after = createColumnVisualResolvers(columns, rows), low: GridCell = {}, high: GridCell = {};
  before[0]!.apply(low, { metric: 10 }); after[0]!.apply(high, { metric: 10 });
  expect(low.style?.backgroundColor).toBe("#ffffff"); expect(high.style?.backgroundColor).toBe("#1a1a1a");
});

it("keeps synchronous preparation free of timers", () => {
  const rows = Array.from({ length: 1000 }, (_, metric) => ({ metric }));
  const columns = [column("one", { kind: "dataBar", field: "metric" }), column("two", { kind: "colorScale", field: "metric" })];
  const template: ReportTemplate = { pages: [{ widthMm: 100, heightMm: 100, components: [{ kind: "list", dataset: "detail", leftMm: 0, topMm: 0, widthMm: 90, rowHeightMm: 2, columns }] }] };
  const timer = vi.spyOn(globalThis, "setTimeout");
  try { createColumnVisualResolvers(columns, rows); paginateTemplate(template, { detail: rows }); expect(timer).not.toHaveBeenCalled(); }
  finally { timer.mockRestore(); }
});

it("slices visual domain preparation for master-detail children too", async () => {
  const size = 20_000, controller = new AbortController();
  let reads = 0, atCancellation = -1, timer: ReturnType<typeof setTimeout> | undefined;
  const children = Array.from({ length: size }, (_, index) => ({ parent: "one", get metric() {
    if (++reads === 1) timer = setTimeout(() => { atCancellation = reads; controller.abort("superseded"); }, 0);
    return index;
  } }));
  const template: ReportTemplate = { pages: [{ widthMm: 100, heightMm: 100_000, components: [{ kind: "list", dataset: "master", leftMm: 0, topMm: 0, widthMm: 90, rowHeightMm: 2,
    columns: [column("id", undefined)], detail: { dataset: "children", parentKey: "id", foreignKey: "parent", columns: [column("metric", { kind: "dataBar", field: "metric" })] } }] }] };
  try {
    await expect(paginateTemplateAsync(template, { master: [{ id: "one" }], children }, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(atCancellation).toBeGreaterThan(0); expect(atCancellation).toBeLessThan(size); expect(reads).toBe(atCancellation);
    await new Promise(resolve => setTimeout(resolve, 0)); expect(reads).toBe(atCancellation);
  } finally { clearTimeout(timer); }
  const data = { master: [{ id: "one" }], children: Array.from({ length: 320 }, (_, index) => ({ parent: "one", metric: index % 9 ? index : 0 })) };
  const next = await paginateTemplateAsync(template, data);
  expect(next).toEqual(paginateTemplate(template, data));
  const bodies = next.plan.pages.flatMap(page => page.components).filter(component => component.table?.id.endsWith(":detail") && component.table.role === "body");
  expect(bodies).toHaveLength(320);
  expect(bodies[0]!.grid!.cells[0]![0]!.dataBar).toMatchObject({ start: 0, end: 0 });
  expect(bodies[319]!.grid!.cells[0]![0]!.dataBar).toMatchObject({ start: 0, end: 1 });
});
