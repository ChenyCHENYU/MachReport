// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { computeDataset, iterateComputedDataset, type ComputedField, type FormulaAdapter } from "../processing/computed";

describe("computation row scopes", () => {
  it("does not retain one-use row scopes while preserving row aggregate and dependency results", () => {
    const input = Array.from({ length: 1000 }, (_, index) => ({ qty: index % 7, price: 2 }));
    const fields: ComputedField[] = [
      { field: "amount", expression: { op: "multiply", args: [{ field: "qty" }, { field: "price" }] } },
      { field: "local", expression: { aggregate: "sum", field: "qty" } },
      { field: "double", expression: { op: "multiply", args: [{ field: "amount" }, { value: 2 }] } },
    ];
    const set = vi.spyOn(WeakMap.prototype, "set");
    let result: ReturnType<typeof computeDataset>;
    try {
      const before = set.mock.calls.length;
      result = computeDataset(input, { fields });
      const writes = set.mock.calls.length - before;
      // Aggregate readers still memoize their actual scope; single-use row
      // scopes do not add another 1000 entries for each of the three fields.
      expect(writes).toBe(input.length);
    } finally { set.mockRestore(); }
    expect(result.rows).toEqual(input.map(row => ({ ...row, amount: row.qty * row.price, local: row.qty, double: row.qty * row.price * 2 })));
    expect(result.issues).toEqual([]);
    const work = iterateComputedDataset(input, { fields });
    let next = work.next();
    while (!next.done) next = work.next();
    expect(next.value).toEqual(result);
  });

  it("keeps distinct singleton adapter contexts for duplicate input identities and every field pass", () => {
    const source = { qty: 0 };
    const input = [source, source];
    const calls: Parameters<FormulaAdapter["evaluate"]>[1][] = [];
    const formula: FormulaAdapter = {
      evaluate(expression, context) {
        calls.push(context);
        expect(context.rows).toEqual([context.row]);
        return expression === "first" ? context.rowIndex : context.row.first;
      },
    };
    const fields: ComputedField[] = [
      { field: "second", expression: "second", dependsOn: ["first"] },
      { field: "first", expression: "first" },
    ];
    const result = computeDataset(input, { fields, formula });
    expect(result).toEqual({ rows: [{ qty: 0, first: 0, second: 0 }, { qty: 0, first: 1, second: 1 }], issues: [] });
    expect(calls.map(call => call.rowIndex)).toEqual([0, 1, 0, 1]);
    expect(new Set(calls.map(call => call.rows)).size).toBe(4);
    expect(calls.map(call => call.rows[0])).toEqual([result.rows[0], result.rows[1], result.rows[0], result.rows[1]]);
    expect(result.rows[0]).not.toBe(result.rows[1]);
    expect(source).toEqual({ qty: 0 });
  });
});
