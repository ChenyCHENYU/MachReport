// @vitest-environment node
import { expect, it, vi } from "vitest";
import { paginateFlowPage, type ReportFlowPlacement } from "../layout/flow-layout";
import type { PlanComponent } from "../schema/render-plan";

function placement(components: PlanComponent[]): ReportFlowPlacement {
  return { page: { widthMm: 100, heightMm: 100, components,
    flow: { bands: [{ componentIds: components.map(component => component.nid!), topMm: 5, heightMm: 5 }] } },
    active() {}, top: () => 0, bottom: () => 100, append() {}, nextPage() {}, takePages: () => [], height: () => 0, list: function* () {} };
}

it("reuses the validated flow index instead of reading every component ID again", () => {
  let reads = 0;
  const components: PlanComponent[] = Array.from({ length: 4000 }, (_, index) => ({ kind: "rect", get nid() { reads++; return `component-${index}`; }, leftMm: 1, topMm: 5, widthMm: 1, heightMm: 1 }));
  const context = placement(components); reads = 0;
  expect([...paginateFlowPage(context)]).toEqual([]);
  // One ID read validates membership, one belongs to the existing placement copy.
  expect(reads).toBe(components.length * 2);
});

it("validates every band before placing any component and retains validation error order", () => {
  const context = placement([{ kind: "rect", nid: "first", leftMm: 1, topMm: 5, widthMm: 1, heightMm: 1 }, { kind: "rect", nid: "last", leftMm: 1, topMm: 20, widthMm: 1, heightMm: 1 }]);
  context.page.flow!.bands = [{ componentIds: ["first"], topMm: 5, heightMm: 5 }, { componentIds: ["missing"], topMm: 20, heightMm: -1 }];
  context.append = vi.fn();
  expect(() => [...paginateFlowPage(context)]).toThrow("尺寸有效且不重叠");
  expect(context.append).not.toHaveBeenCalled();
  context.page.flow!.bands[1]!.heightMm = 5;
  expect(() => [...paginateFlowPage(context)]).toThrow("流式区域组件缺失、重复或包含页锚点：missing");
  expect(context.append).not.toHaveBeenCalled();
});
