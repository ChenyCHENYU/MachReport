// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTableTemplate } from "../builder/table-template";
import { capturePlanGuard, captureSessionGuard } from "../editing/session-snapshot";
import type { ReportEditSessionPart } from "../editing/session-data";
import type { RenderPlan } from "../schema/render-plan";

afterEach(() => vi.restoreAllMocks());
const template = () => createTableTemplate({ columns: [{ field: "id", header: "ID" }], listOptions: { rowKey: "id" } });
function fixture() {
  const nested = { label: "before" }, date = new Date("2026-11-15T00:00:00Z");
  const row: Record<string, unknown> = { id: "0001", zero: -0, missing: undefined, nan: NaN, flag: false, nested, date };
  const parts: ReportEditSessionPart[] = [{ template: template(), datasets: { detail: [row] } }];
  return { row, nested, date, parts };
}

describe("single-pass exact edit snapshot fences", () => {
  it("reads each captured row property descriptor once per guard check", () => {
    const rows = Array.from({ length: 1000 }, (_, index) => Object.fromEntries(Array.from({ length: 12 }, (_, field) => [`f${field}`, field ? index : `ID-${index}`])));
    const guard = captureSessionGuard([{ template: template(), datasets: { detail: rows } }]);
    const watched = new Set(rows), original = Object.getOwnPropertyDescriptor;
    let descriptors = 0;
    vi.spyOn(Object, "getOwnPropertyDescriptor").mockImplementation((object, key) => {
      if (watched.has(object) && key !== "toJSON") descriptors++;
      return original(object, key);
    });
    expect(guard()).toBe(true);
    expect(descriptors).toBe(12_000);
  });

  it.each([
    ["scalar", ({ row }: ReturnType<typeof fixture>) => { row.flag = true; }],
    ["signed zero", ({ row }: ReturnType<typeof fixture>) => { row.zero = 0; }],
    ["undefined presence", ({ row }: ReturnType<typeof fixture>) => { delete row.missing; }],
    ["nested", ({ nested }: ReturnType<typeof fixture>) => { nested.label = "after"; }],
    ["date", ({ date }: ReturnType<typeof fixture>) => { date.setTime(0); }],
    ["prototype", ({ row }: ReturnType<typeof fixture>) => { Object.setPrototypeOf(row, null); }],
    ["enumerability", ({ row }: ReturnType<typeof fixture>) => { Object.defineProperty(row, "flag", { enumerable: false }); }],
    ["extra hidden field", ({ row }: ReturnType<typeof fixture>) => { Object.defineProperty(row, "hidden", { value: 1 }); }],
    ["symbol", ({ row }: ReturnType<typeof fixture>) => { Object.defineProperty(row, Symbol("hidden"), { value: 1 }); }],
    ["key order", ({ row }: ReturnType<typeof fixture>) => { delete row.flag; row.flag = false; }],
    ["sparse array", ({ parts }: ReturnType<typeof fixture>) => { delete parts[0]!.datasets.detail![0]; }],
    ["array length", ({ parts }: ReturnType<typeof fixture>) => { parts[0]!.datasets.detail!.length = 2; }],
  ] as const)("still rejects %s changes", (_label, change) => {
    const input = fixture(), guard = captureSessionGuard(input.parts);
    expect(guard()).toBe(true); change(input); expect(guard()).toBe(false);
  });

  it("rejects accessors without invoking them and permits ordinary descriptor freezing", () => {
    const input = fixture(), guard = captureSessionGuard(input.parts), getter = vi.fn(() => false);
    Object.defineProperty(input.row, "flag", { enumerable: true, get: getter });
    expect(guard()).toBe(false); expect(getter).not.toHaveBeenCalled();
    const stable = fixture(), stableGuard = captureSessionGuard(stable.parts);
    Object.freeze(stable.row); Object.freeze(stable.nested); Object.freeze(stable.parts[0]!.datasets.detail);
    expect(stableGuard()).toBe(true);
  });

  it("keeps null prototypes, shared identities, invalid dates and raw scalar comparisons exact", () => {
    const metadata = Object.assign(Object.create(null) as Record<string, unknown>, { id: "0001", zero: -0, flag: false, missing: undefined, date: new Date(NaN) });
    const plan: RenderPlan = { schemaVersion: "guard", pages: [{ pageWidthMm: 80, pageHeightMm: 55, meta: { a: metadata, b: metadata }, components: [] }] };
    const guard = capturePlanGuard(plan);
    expect(guard()).toBe(true);
    (metadata.date as Date).setTime(NaN); expect(guard()).toBe(true);
    (metadata.date as Date).setTime(0); expect(guard()).toBe(false);
    (metadata.date as Date).setTime(NaN); expect(guard()).toBe(true);
    plan.pages[0]!.meta!.b = { ...metadata }; expect(guard()).toBe(false);
  });
});
