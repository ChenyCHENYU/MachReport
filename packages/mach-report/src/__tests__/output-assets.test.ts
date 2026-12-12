// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { OutputAssetError, resolvePlanAssets, type ComponentImageContext } from "../output/assets";
import { resolvePageAssets } from "../output/asset-resolution";
import { renderPlanToPdf } from "../pdf/render-pdf";
import type { GridCell, PlanComponent, RenderPlan } from "../schema/render-plan";
import { componentTreeIssue } from "../schema/component-tree";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const qr = (): PlanComponent => ({ kind: "qrcode", leftMm: 1, topMm: 1, widthMm: 10, heightMm: 10 });
const makePlan = (...components: PlanComponent[]): RenderPlan => ({ schemaVersion: "assets", pages: [{ pageWidthMm: 50, pageHeightMm: 50, components }] });

describe("optional image renderer adapters", () => {
  it("resolves a single virtualized page without copying its siblings and keeps the original index", async () => {
    const plan = makePlan(qr());
    const source = plan.pages[0]!;
    const other = vi.fn(() => source);
    Object.defineProperty(plan.pages, 0, { get: other });
    plan.pages[999] = source;
    const renderer = vi.fn((_context: ComponentImageContext) => PNG);
    const page = await resolvePageAssets(plan, 999, { assetRenderers: { qrcode: renderer } });
    expect(other).not.toHaveBeenCalled();
    expect(renderer.mock.calls[0]![0].pageIndex).toBe(999);
    expect(page.components[0]!.imageData).toBe(PNG);
    expect(source.components[0]!.imageData).toBeUndefined();
  });

  it("checks scalar grid children once while validating bounds and inspecting existing media", async () => {
    let reads = 0;
    const cells: GridCell[][] = Array.from({ length: 200 }, () => Array.from({ length: 40 }, () => ({
      text: "scalar", get children() { reads++; return undefined; }
    })));
    const input = makePlan({ kind: "rect", leftMm: 0, topMm: 0, widthMm: 40, heightMm: 200, grid: { cells } });
    const result = await resolvePlanAssets(input);
    expect(result.plan).toBe(input);
    expect(result.diagnostics).toEqual([]);
    expect(reads).toBe(8_000);
  });

  it("preserves tree error precedence over media budgets and counts shared structural occurrences", async () => {
    const cyclic = qr();
    cyclic.grid = { cells: [[{ children: [cyclic] }]] };
    await expect(resolvePlanAssets(makePlan({ ...qr(), imageData: PNG }, cyclic), { maxImageBytes: 1 }))
      .rejects.toThrow("循环");
    const shared: PlanComponent = { kind: "rect", leftMm: 0, topMm: 0, widthMm: 10, heightMm: 10, grid: { cells: [[{ text: "shared" }]] } };
    const components = new Set<unknown>();
    expect(componentTreeIssue([shared, shared], "$.components", { nodes: 999_997, collection: { components } })?.message).toContain("100万个");
    expect(components.size).toBe(1);
  });

  it("still checks nested existing media without adapters and honors cancellation during inspection", async () => {
    const existing = { ...qr(), imageData: PNG };
    const input = makePlan({ kind: "rect", leftMm: 0, topMm: 0, widthMm: 20, heightMm: 20, grid: { cells: [[{ children: [existing, existing] }]] } });
    await expect(resolvePlanAssets(input, { maxImageBytes: 1 })).rejects.toMatchObject({ code: "image-budget-exceeded" });
    expect((await resolvePlanAssets(input)).plan).toBe(input);
    const controller = new AbortController(), reason = new Error("cancel media inspection");
    const cancelled = makePlan({ ...qr(), get imageData() { controller.abort(reason); return PNG; } }, existing);
    await expect(resolvePlanAssets(cancelled, { signal: controller.signal })).rejects.toBe(reason);
  });

  it("rejects malformed page, grid, row and child containers even without asset adapters", async () => {
    const malformed: unknown[] = [
      { schemaVersion: "test", pages: [{ pageWidthMm: 50, pageHeightMm: 50, components: null }] },
      makePlan({ ...qr(), grid: { cells: {} } } as unknown as PlanComponent),
      makePlan({ ...qr(), grid: { cells: [null] } } as unknown as PlanComponent),
      makePlan({ ...qr(), grid: { cells: [[{ children: {} }]] } } as unknown as PlanComponent),
    ];
    for (const input of malformed) await expect(resolvePlanAssets(input as RenderPlan)).rejects.toBeInstanceOf(TypeError);
    await expect(resolvePlanAssets(malformed[0] as RenderPlan, { assetBudget: { maxAssets: 0 } })).rejects.toBeInstanceOf(RangeError);
    const cyclic = qr(); cyclic.grid = { cells: [[{ children: [cyclic] }]] };
    await expect(resolvePlanAssets(makePlan({ ...qr(), grid: { cells: {} } } as unknown as PlanComponent, cyclic))).rejects.toThrow("循环");
  });

  it("reuses ordinary grid rows without scheduling a Promise for every scalar cell", async () => {
    const grid = { cells: Array.from({ length: 100 }, () => Array.from({ length: 100 }, () => ({ text: "ordinary" }))) };
    const input = makePlan({ kind: "rect", leftMm: 0, topMm: 0, widthMm: 20, heightMm: 20, grid });
    const renderer = vi.fn(() => PNG);
    let turns = 0, active = true;
    const pulse = () => { if (active) { turns++; queueMicrotask(pulse); } };
    queueMicrotask(pulse);
    try {
      const result = await resolvePlanAssets(input, { assetRenderers: { qrcode: renderer } });
      expect(result.plan).toBe(input); expect(renderer).not.toHaveBeenCalled();
      expect(turns).toBeLessThan(30);
    } finally { active = false; }
  });
  it("preserves untouched grid rows and cells when only one nested asset changes", async () => {
    const rows: (GridCell | null)[][] = [[{ text: "ordinary" }, null], [{ text: "kept" }, { children: [qr()] }]];
    const input = makePlan({ kind: "rect", leftMm: 0, topMm: 0, widthMm: 20, heightMm: 20, grid: { cells: rows } });
    const result = await resolvePlanAssets(input, { assetRenderers: { qrcode: () => PNG } });
    const resolved = result.plan.pages[0]!.components[0]!.grid!.cells;
    expect(resolved[0]).toBe(rows[0]);
    expect(resolved[1]![0]).toBe(rows[1]![0]);
    expect(resolved[1]![1]!.children![0]!.imageData).toBe(PNG);
    expect(rows[1]![1]!.children![0]!.imageData).toBeUndefined();
  });
  it("resolves nested grid assets immutably, deduplicates reused component objects and preserves existing images", async () => {
    const code = qr();
    const nested: PlanComponent = { kind: "rect", leftMm: 0, topMm: 0, widthMm: 20, heightMm: 20, grid: { cells: [[{ children: [code] }]] } };
    const existing = { ...qr(), imageData: PNG };
    const input = makePlan(code, nested, existing);
    const renderer = vi.fn(() => PNG);
    const result = await resolvePlanAssets(input, { assetRenderers: { qrcode: renderer } });
    expect(renderer).toHaveBeenCalledOnce();
    expect(result.plan.pages[0]!.components[0]!.imageData).toBe(PNG);
    expect(result.plan.pages[0]!.components[1]!.grid!.cells[0]![0]!.children![0]!.imageData).toBe(PNG);
    expect(result.plan.pages[0]!.components[2]).toBe(existing);
    expect(input.pages[0]!.components[0]!.imageData).toBeUndefined();
    expect(input.pages[0]!.components[1]).toBe(nested);
    expect(result.diagnostics).toEqual([]);
  });

  it("passes the nested path and AbortSignal to external renderers", async () => {
    const renderer = vi.fn((_context: ComponentImageContext) => PNG);
    const input = makePlan({ kind: "rect", leftMm: 0, topMm: 0, widthMm: 20, heightMm: 20, grid: { cells: [[{ children: [qr()] }]] } });
    await resolvePlanAssets(input, { assetRenderers: { qrcode: renderer } });
    expect(renderer.mock.calls[0]).toBeDefined();
    const context = renderer.mock.calls[0]![0];
    expect(context.componentPath).toEqual([0, 0, 0]);
    expect(context.signal).toBeInstanceOf(AbortSignal);
  });

  it("fails explicitly by default and supports an explicit diagnostic placeholder policy", async () => {
    const input = makePlan(qr());
    const renderer = () => { throw new Error("renderer offline"); };
    await expect(resolvePlanAssets(input, { assetRenderers: { qrcode: renderer } })).rejects.toBeInstanceOf(OutputAssetError);
    const result = await resolvePlanAssets(input, { assetRenderers: { qrcode: renderer }, assetFailure: "placeholder" });
    expect(result.plan).toBe(input);
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: "asset-render-failed", kind: "qrcode", componentPath: [] })]);
  });

  it("limits asset count and payload bytes without silently truncating output", async () => {
    await expect(resolvePlanAssets(makePlan(qr(), qr()), { assetRenderers: { qrcode: () => PNG }, assetBudget: { maxAssets: 1 } })).rejects.toMatchObject({ diagnostic: { code: "asset-budget-exceeded" } });
    await expect(resolvePlanAssets(makePlan(qr()), { assetRenderers: { qrcode: () => PNG }, assetBudget: { maxImageBytes: 1 } })).rejects.toMatchObject({ diagnostic: { code: "asset-budget-exceeded" } });
  });

  it("counts the actual bytes of padded base64 at both image and aggregate limits", async () => {
    const bytes = Buffer.from(PNG.split(",")[1]!, "base64").byteLength;
    const input = makePlan(qr(), qr());
    const options = { assetRenderers: { qrcode: () => PNG }, assetBudget: { maxImageBytes: bytes, maxTotalImageBytes: bytes * 2 } };
    const result = await resolvePlanAssets(input, options);
    expect(result.plan.pages[0]!.components.map(component => component.imageData)).toEqual([PNG, PNG]);
    options.assetBudget.maxTotalImageBytes--;
    await expect(resolvePlanAssets(input, options)).rejects.toMatchObject({ diagnostic: { code: "asset-budget-exceeded", componentIndex: 1 } });
  });

  it("rejects a synchronous renderer that finishes past the deadline before timers can fire", async () => {
    let now = 100;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const onDiagnostic = vi.fn();
    const renderer = vi.fn(() => { now += 51; return PNG; });
    try {
      await expect(resolvePlanAssets(makePlan(qr(), qr()), {
        assetRenderers: { qrcode: renderer }, assetBudget: { maxDurationMs: 50 }, onDiagnostic, assetFailure: "placeholder",
      })).rejects.toMatchObject({ diagnostic: { code: "asset-budget-exceeded", componentIndex: 0 } });
      expect(renderer).toHaveBeenCalledOnce();
      expect(onDiagnostic).toHaveBeenCalledOnce();
    } finally { clock.mockRestore(); }
  });

  it("rejects remote URL output from an adapter; image assets must be self-contained", async () => {
    await expect(resolvePlanAssets(makePlan(qr()), { assetRenderers: { qrcode: () => "https://example.test/code.png" } })).rejects.toMatchObject({ diagnostic: { code: "asset-render-failed" } });
  });

  it("aborts pending adapters that ignore the signal, with no late mutation", async () => {
    const input = makePlan(qr());
    const controller = new AbortController();
    const pending = resolvePlanAssets(input, { assetRenderers: { qrcode: () => new Promise(() => {}) }, signal: controller.signal });
    controller.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
    expect(input.pages[0]!.components[0]!.imageData).toBeUndefined();
  });

  it("enforces a wall-clock budget while an adapter is pending", async () => {
    await expect(resolvePlanAssets(makePlan(qr()), { assetRenderers: { qrcode: () => new Promise(() => {}) }, assetBudget: { maxDurationMs: 10 } })).rejects.toThrow("maxDurationMs");
  });

  it("resolves only requested pages and does not call adapters for untouched page windows", async () => {
    const input = makePlan(qr());
    input.pages.push({ ...input.pages[0]!, components: [qr()] });
    const renderer = vi.fn(() => PNG);
    const result = await resolvePlanAssets(input, { assetRenderers: { qrcode: renderer }, start: 1, end: 1 });
    expect(renderer).toHaveBeenCalledOnce();
    expect(result.plan.pages[0]).toBe(input.pages[0]);
    expect(result.plan.pages[1]!.components[0]!.imageData).toBe(PNG);
  });

  it("PDF invokes an optional QR adapter automatically and embeds its output", async () => {
    const result = await renderPlanToPdf(makePlan(qr()), { assetRenderers: { qrcode: () => PNG } });
    expect(result.diagnostics).toEqual([]);
    expect(result.fidelityWarnings).toEqual([]);
    expect(result.pageErrors).toEqual([]);
    expect(result.bytes.byteLength).toBeGreaterThan(800);
  });
});
