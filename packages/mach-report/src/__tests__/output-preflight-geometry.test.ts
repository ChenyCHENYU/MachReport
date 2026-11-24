// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { inspectOutputCapabilities } from "../output/capabilities";
import * as geometry from "../render/grid-geometry";
import type { PlanComponent, RenderPlan } from "../schema/render-plan";

const text = (): PlanComponent => ({ kind: "text", leftMm: 0, topMm: 0, widthMm: 2, heightMm: 2, text: "nested" });
function table(child: PlanComponent): RenderPlan {
  const cells = Array.from({ length: 200 }, (_, row) => Array.from({ length: 40 }, (_, column) => row === 0 && column === 0 ? { children: [child] } : { text: "scalar" }));
  return { schemaVersion: "preflight", pages: [{ pageWidthMm: 200, pageHeightMm: 400, components: [
    { kind: "rect", leftMm: 0, topMm: 0, widthMm: 200, heightMm: 400, grid: { cells } }
  ] }] };
}
afterEach(() => vi.restoreAllMocks());

describe("nested Excel preflight geometry", () => {
  it("does not materialize a full grid layout to inspect an ordinary nested text run", () => {
    const layout = vi.spyOn(geometry, "resolveGridLayout");
    expect(inspectOutputCapabilities(table(text()), "xlsx")).toEqual([]);
    expect(layout).not.toHaveBeenCalled();
  });

  it("keeps nested-grid and text style diagnostics without resolving unused clipping bounds", () => {
    const layout = vi.spyOn(geometry, "resolveGridLayout");
    expect(inspectOutputCapabilities(table({ ...text(), leftMm: 1 }), "xlsx")).toEqual([
      expect.objectContaining({ code: "unsupported-style", componentPath: [0, 0, 0] })
    ]);
    expect(inspectOutputCapabilities(table({ ...text(), grid: { cells: [[{ text: "inner" }]] } }), "xlsx")).toEqual([
      expect.objectContaining({ code: "nested-components-omitted", componentPath: [0, 0, 0] })
    ]);
    expect(layout).not.toHaveBeenCalled();
  });

  it("still resolves merged image bounds once, including padding and indentation", () => {
    const layout = vi.spyOn(geometry, "resolveGridLayout");
    const image: PlanComponent = { kind: "image", leftMm: 0, topMm: 0, widthMm: 45, heightMm: 16, imageData: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" };
    const input: RenderPlan = { schemaVersion: "preflight", pages: [{ pageWidthMm: 50, pageHeightMm: 20, components: [
      { kind: "rect", leftMm: 0, topMm: 0, widthMm: 50, heightMm: 20, grid: { colWidthsMm: [20, 30], rowHeightsMm: [20], paddingMm: 2,
        cells: [[{ colSpan: 2, indentMm: 1, children: [image, { ...image, widthMm: 46 }] }, null]] } }
    ] }] };
    expect(inspectOutputCapabilities(input, "xlsx")).toEqual([
      expect.objectContaining({ code: "unsupported-style", componentPath: [0, 0, 1], message: expect.stringContaining("clip a child image") })
    ]);
    expect(layout).toHaveBeenCalledTimes(1);
  });
});
