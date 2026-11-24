// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createMatrixTable, estimateMatrixTable, type MatrixTableOptions } from "../processing/matrix";
import { aggregateRows } from "../processing/aggregate";

function fixture(count: number) {
  return Array.from({ length: count }, (_, index) => ({ r0: `Plant${index % 2}`, r1: `Grade${index % 4}`, r2: index % 4, r3: index % 8,
    c0: 2026, c1: index % 3, c2: index % 6, value: index % 11 }));
}
const options: MatrixTableOptions = { rowFields: ["r0", "r1", "r2", "r3"], columnFields: ["c0", "c1", "c2"], measures: [{ field: "value", op: "count" }], totals: true };
function own(row: Record<string, unknown>, field: string): unknown { return Object.prototype.hasOwnProperty.call(row, field) ? row[field] : null; }
function sameDimensions(left: Record<string, unknown>, right: Record<string, unknown>, fields: readonly string[]): boolean {
  return fields.every(field => own(left, field) === own(right, field));
}
/** Independent per-cell sample scans; no production matrix key/member/cache helpers. */
function referenceRows(input: Record<string, unknown>[], config: MatrixTableOptions): Record<string, unknown>[] {
  const unique = (fields: readonly string[]) => input.filter((row, index) => input.findIndex(first => sameDimensions(first, row, fields)) === index);
  const rows = unique(config.rowFields), columns = unique(config.columnFields);
  const output = rows.map(row => ({ rowLabel: config.rowFields.map(field => own(row, field) == null ? "" : String(own(row, field))).join(" / ") }) as Record<string, unknown>);
  const total: Record<string, unknown> = { rowLabel: "合计" };
  config.measures.forEach((measure, metric) => {
    const request = { ...measure, field: measure.valueField ?? measure.field };
    columns.forEach((column, index) => {
      const samples = input.filter(row => sameDimensions(row, column, config.columnFields));
      rows.forEach((row, rowIndex) => { output[rowIndex]![`c${index}_${metric}`] = aggregateRows(samples.filter(sample => sameDimensions(sample, row, config.rowFields)), request); });
      total[`c${index}_${metric}`] = aggregateRows(samples, request);
    });
    rows.forEach((row, index) => { output[index]![`total_${metric}`] = aggregateRows(input.filter(sample => sameDimensions(sample, row, config.rowFields)), request); });
    total[`total_${metric}`] = aggregateRows(input, request);
  });
  return [...output, total];
}

describe("flat matrix bounded dimension preparation", () => {
  it("does not format unused preflight labels and formats each displayed dimension only once", () => {
    const input = fixture(1024);
    const formatScalar = vi.spyOn(globalThis, "String");
    let estimated: ReturnType<typeof estimateMatrixTable>, preflightFormatted: number, formatted: number, result: ReturnType<typeof createMatrixTable>;
    try {
      estimated = estimateMatrixTable(input, options);
      preflightFormatted = formatScalar.mock.calls.length;
      result = createMatrixTable(input, options);
      formatted = formatScalar.mock.calls.length;
    } finally { formatScalar.mockRestore(); }
    expect(preflightFormatted).toBe(0);
    expect(estimated).toEqual({ rowCount: 9, columnCount: 8, cells: 72 });
    expect(formatted).toBe(8 * 4 + 6 * 3);
    expect(result.rows.at(-1)!.total_0).toBe(1024);
    expect(result.rows[0]!.rowLabel).toBe("Plant0 / Grade0 / 0 / 0");
  });

  it("still reads every dimension in both passes and does not attach caches to frozen input", () => {
    let reads = 0;
    const input = fixture(128).map(row => Object.freeze(Object.fromEntries(Object.entries(row).map(([field, value]) => [field, value]))));
    const observed = input.map(row => Object.freeze(Object.defineProperties({ value: row.value }, Object.fromEntries([...options.rowFields, ...options.columnFields].map(field => [field, { enumerable: true, get() { reads++; return row[field as keyof typeof row]; } }])))));
    createMatrixTable(observed, options);
    expect(reads).toBe(input.length * 7 * 2);
    expect(Reflect.ownKeys(observed[0]!)).toEqual(["value", ...options.rowFields, ...options.columnFields]);
  });

  it("rejects previously unbudgeted row and column identities before reading any measure", () => {
    for (const changedField of ["r", "c"] as const) {
      let dimensions = 0, measures = 0;
      const row = { r: "row", c: "column", get value() { measures++; return 1; } };
      Object.defineProperty(row, changedField, { enumerable: true, get() { return dimensions++ ? "unbudgeted" : changedField; } });
      expect(() => createMatrixTable([row], { rowFields: ["r"], columnFields: ["c"], measures: [{ field: "value", op: "sum" }], maxRows: 1, maxColumns: 1 })).toThrow(/维度.*变化/);
      expect(measures).toBe(0);
    }
  });

  it("keeps expansion checks before measures even with repeated dimensions and multiple outputs", () => {
    let measures = 0;
    const input = fixture(1024).map(row => ({ ...row, get value() { measures++; throw new Error("measure must remain unread"); } }));
    for (const budget of [{ maxRows: 1 }, { maxColumns: 1 }, { maxCells: 1 }, { maxInputRows: 1 }]) {
      expect(() => createMatrixTable(input, { ...options, ...budget })).toThrow(/预算/);
    }
    expect(measures).toBe(0);
  });

  it("matches independent per-cell scans for typed dimensions, duplicate labels, zero/null and exact weighted totals", () => {
    const values = [null, undefined, 0, -0, false, "0", "A / B", "__proto__", ""];
    const input: Record<string, unknown>[] = values.flatMap((r0, index) => [0, 1, 2].map(n => ({ r0, r1: n === 2 ? "B / C" : "C", c0: n % 2 ? false : "false", c1: index % 2,
      value: n === 2 ? null : index + n, decimal: n === 2 ? null : index % 2 ? "0.1" : "0.2", weight: n + 1 })));
    input.push({ r0: "A", r1: "B / C / C", c0: false, c1: 0, value: 0, decimal: "0.1", weight: 2 });
    const config: MatrixTableOptions = { rowFields: ["r0", "r1"], columnFields: ["c0", "c1"], totals: true, measures: [
      { field: "value", op: "avg" }, { field: "weighted", valueField: "value", weightField: "weight", op: "weightedAvg" },
      { field: "decimal", op: "sum", numeric: "decimal", digits: 3 }, { field: "count", valueField: "value", op: "count" },
    ] };
    const result = createMatrixTable(input, config);
    expect(result.rows).toEqual(referenceRows(input, config));
    expect(result.columns.filter(column => column.field === "rowLabel")).toEqual([{ field: "rowLabel", header: "r0 / r1", semanticRole: "dimension" }]);
    expect(result.rows.filter(row => row.rowLabel === " / C")).toHaveLength(3); // null, undefined and empty text keep distinct identities.
  });

  it("uses fresh member labels and values on later calls without mutating prior results", () => {
    const input = [{ r: "original", c: "first", value: 1 }];
    const config: MatrixTableOptions = { rowFields: ["r"], columnFields: ["c"], measures: [{ field: "value", op: "sum" }] };
    const original = createMatrixTable(input, config);
    Object.assign(input[0]!, { r: "updated", c: "second", value: 2 });
    expect(createMatrixTable(input, config)).toMatchObject({ rows: [{ rowLabel: "updated", c0_0: 2 }], columns: [{ header: "r" }, { header: "second · value (sum)" }] });
    expect(original.rows).toEqual([{ rowLabel: "original", c0_0: 1 }]);
  });
});
