import { expect, test, type Page } from "@playwright/test";
import type { PlanComponent, RenderPlan } from "../packages/mach-report/src/index";
import type { MachReportHandle, ReportLocateEvent } from "../packages/mach-report/src/vue/index";

type Scenarios = "standalone" | "mixed" | "narrow";
type Location = { source: ReportLocateEvent["source"]; visible: boolean };
type FixtureWindow = Window & { __paneBoundary: { report: MachReportHandle; locations: Location[] } };

async function mount(page: Page, kind: Scenarios): Promise<void> {
  await page.goto("http://localhost:8610");
  await expect(page.getByText("产品出库单")).toBeVisible();
  await page.evaluate(async kind => {
    const entry = await fetch("/src/main.ts").then(response => response.text());
    const vueUrl = entry.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    const reportUrl = entry.match(/from ["']([^"']*mach-report\/src\/vue\/index\.ts[^"']*)["']/)?.[1];
    if (!vueUrl || !reportUrl) throw new Error("Missing fixture module URLs");
    const { createApp, h } = await import(vueUrl) as typeof import("vue");
    const { ReportPreview, useMachReport } = await import(reportUrl) as typeof import("../packages/mach-report/src/vue/index");
    const columns = (count: number) => Array<number>(count).fill(38);
    const values = (count: number, prefix: string) => columns(count).map((_, index) => ({ text: prefix + (index + 1) }));
    const row = (id: string, role: "header" | "body", index: number, count: number, prefix: string, top: number): PlanComponent => ({
      kind: "rect", leftMm: 10, topMm: top, widthMm: count * 38, heightMm: 10,
      table: { id, role, rowIndex: index, columnKeys: columns(count).map((_, column) => "c" + (column + 1)) },
      grid: { colWidthsMm: columns(count), cells: [values(count, prefix)] }
    });
    const detail = (id: string, rowCount: number, count: number, top: number) => Array.from({ length: rowCount }, (_, index) => row(id, "body", index, count, id + index + "-", top + 10 * index));
    let components: PlanComponent[];
    if (kind === "standalone") {
      components = [{ kind: "rect", leftMm: 10, topMm: 16, widthMm: 380, heightMm: 400,
        grid: { colWidthsMm: columns(10), rowHeightsMm: Array<number>(40).fill(10), cells: Array.from({ length: 40 }, (_, index) => values(10, "row-" + index + "-")) } }];
    } else {
      components = [row("a", "header", -1, 10, "FIRST-", 18), ...detail("a", kind === "mixed" ? 5 : 50, 10, 28)];
      if (kind === "mixed") components.push(row("b", "header", -1, 3, "SECOND-", 106), ...detail("b", 45, 3, 116));
    }
    const plan: RenderPlan = { schemaVersion: "fixture", pages: [{ layout: "wide", pageWidthMm: 400, pageHeightMm: 590, components }] };
    const target = document.createElement("div");
    target.id = "pane-boundaries";
    target.style.cssText = "position:fixed;inset:0;z-index:9999;background:white";
    document.body.append(target);
    const report = useMachReport(), locations: Location[] = [];
    (window as FixtureWindow).__paneBoundary = { report, locations };
    function located(event: ReportLocateEvent): void {
      const { pageIndex, componentIndex, rowIndex, columnIndex } = event.address;
      const cell = target.querySelector<HTMLElement>(`[data-page="${pageIndex + 1}"] [data-mr-component-index="${componentIndex}"] td[data-mr-row-index="${rowIndex}"][data-mr-column-index="${columnIndex}"]`);
      const mark = event.source === "search" ? cell?.querySelector<HTMLElement>(".mrp-hit-current") : cell;
      const box = mark?.getBoundingClientRect();
      const hit = box && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      locations.push({ source: event.source, visible: !!hit && !!mark?.contains(hit) });
    }
    createApp({ render: () => h(ReportPreview, {
      ref: report.ref, reportId: kind, fetcher: async () => plan, height: "100vh",
      interaction: { freezeHeaders: true, frozenColumns: kind === "narrow" ? 2 : kind === "standalone" ? 1 : 0 },
      showExport: false, showPrint: false, showPdfWindow: false, onLocateComplete: located
    }) }).mount(target);
  }, kind);
  await expect(page.locator("#pane-boundaries .mrp-page-holder td").first()).toBeVisible();
}

test("同页异宽表切换时上一张表头离开可视区", async ({ page }) => {
  await mount(page, "mixed");
  const report = page.locator("#pane-boundaries");
  const viewport = report.locator(".mrp-body");
  for (const zoom of ["100%", "150%"]) {
    await report.getByRole("button", { name: zoom, exact: true }).click();
    const result = await viewport.evaluate(element => {
      element.scrollTop = 0;
      const previous = Array.from(element.querySelectorAll('[role="columnheader"]')).find(cell => cell.textContent === "FIRST-4")!;
      const current = Array.from(element.querySelectorAll('[role="columnheader"]')).find(cell => cell.textContent === "SECOND-1")!;
      const top = element.getBoundingClientRect().top;
      element.scrollTop = current.getBoundingClientRect().top - top + 72;
      const currentBox = current.getBoundingClientRect();
      return { previous: previous.getBoundingClientRect().bottom - top, current: currentBox.top - top,
        hit: current.contains(document.elementFromPoint(currentBox.left + 10, currentBox.top + 10)) };
    });
    expect(result.previous).toBeLessThan(0);
    expect(result.current).toBeCloseTo(0, 0);
    expect(result.hit).toBe(true);
  }
});

test("静态网格原生冻结首行，单个长页保留键盘翻屏", async ({ page }) => {
  await mount(page, "standalone");
  const report = page.locator("#pane-boundaries"), viewport = report.locator(".mrp-body");
  for (const zoom of ["100%", "150%"]) {
    await report.getByRole("button", { name: zoom, exact: true }).click();
    const result = await viewport.evaluate(element => {
      const header = element.querySelector('td[data-mr-row-index="0"][data-mr-column-index="1"]')!;
      element.scrollTop = 420;
      const view = element.getBoundingClientRect(), box = header.getBoundingClientRect();
      return { top: box.top - view.top, position: getComputedStyle(header).position, hit: header.contains(document.elementFromPoint(box.left + 10, box.top + 10)) };
    });
    expect(result).toEqual({ top: 0, position: "sticky", hit: true });
  }
  await viewport.focus();
  await viewport.press("End");
  await expect.poll(() => viewport.evaluate(element => Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop))).toBeLessThan(2);
  await viewport.press("Home");
  await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(0);
  await viewport.press("PageDown");
  await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
});

test("窄窗口 150% 仍能横滚并定位到真实可见的普通列", async ({ page }) => {
  await page.setViewportSize({ width: 380, height: 850 });
  await mount(page, "narrow");
  const report = page.locator("#pane-boundaries");
  await report.getByRole("button", { name: "100%", exact: true }).click();
  await expect(report.locator('[data-page="1"] [role="columnheader"].mrp-cell-column-frozen')).toHaveCount(2);
  await report.getByRole("button", { name: "150%", exact: true }).click();
  await expect(report.locator('[data-page="1"] [role="columnheader"].mrp-cell-column-frozen')).toHaveCount(1);
  expect(await page.evaluate(() => (window as FixtureWindow).__paneBoundary.report.focusCell({ pageIndex: 0, componentIndex: 26, rowIndex: 0, columnIndex: 7 }))).toBe(true);
  await report.getByRole("button", { name: "内容搜索", exact: true }).click();
  await report.getByRole("textbox", { name: "内容搜索", exact: true }).fill("a25-8");
  await expect(report.locator(".mrp-search-count")).toHaveText("1/1");
  await expect.poll(() => page.evaluate(() => (window as FixtureWindow).__paneBoundary.locations)).toEqual([
    { source: "cell", visible: true }, { source: "search", visible: true }
  ]);
  const blocked = await page.evaluate(async () => {
    const { report, locations } = (window as FixtureWindow).__paneBoundary;
    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;z-index:10000";
    document.body.append(overlay);
    try {
      const success = await report.focusCell({ pageIndex: 0, componentIndex: 2, rowIndex: 0, columnIndex: 3 });
      return { success, events: locations.length };
    } finally { overlay.remove(); }
  });
  expect(blocked).toEqual({ success: false, events: 2 });
});
