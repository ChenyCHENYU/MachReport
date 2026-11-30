import { expect, test, type Page } from "@playwright/test";
import type { PlanComponent, RenderPlan } from "../packages/mach-report/src/index";
import type { MachReportHandle } from "../packages/mach-report/src/vue/controller";

type FixtureWindow = Window & { __gridNavigation: MachReportHandle; __reloadGrid: () => Promise<void> };
const scrollTopInPage21 = 10_760;

async function mountGrid(page: Page, splitTables = false): Promise<void> {
  await page.goto("http://localhost:8610");
  await expect(page.getByText("产品出库单")).toBeVisible();
  await page.evaluate(async (split) => {
    const entry = await fetch("/src/main.ts").then(response => response.text());
    const vueUrl = entry.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    const reportUrl = entry.match(/from ["']([^"']*mach-report\/src\/vue\/index\.ts[^"']*)["']/)?.[1];
    if (!vueUrl || !reportUrl) throw new Error("Missing fixture module URLs");
    const { createApp, h } = await import(vueUrl) as typeof import("vue");
    const { ReportPreview, useMachReport } = await import(reportUrl) as typeof import("../packages/mach-report/src/vue/index");
    const plan: RenderPlan = { schemaVersion: "fixture", pages: Array.from({ length: split ? 2 : 30 }, (_, pageIndex) => {
      const id = split ? `fixture-${pageIndex}` : "fixture";
      const title = split ? (pageIndex === 0 ? "甲班明细" : "乙班明细") : "电炉实绩记录";
      const components = Array.from({ length: 9 }, (_, item): PlanComponent => {
        const heading = item === 0, row = (split ? 0 : pageIndex * 8) + item - 1;
        return {
          kind: "rect", leftMm: 10, topMm: 16 + item * 12, widthMm: 114, heightMm: 12,
          table: { id, title, role: heading ? "header" : "body", rowIndex: heading ? -1 : row, columnKeys: ["heat", "grade", "mass"] },
          grid: { colWidthsMm: [38, 38, 38], cells: heading
            ? [[{ text: "冶炼信息", colSpan: 2 }, { text: "钢水重 (t)", rowSpan: 2 }], [{ text: "炉号" }, { text: "钢种" }]]
            : [[{ text: "Heat-" + row }, { text: "Grade-" + row }, { text: String(204 + row) }]] }
        };
      });
      return { layout: "wide", pageWidthMm: 140, pageHeightMm: 140, components };
    }) };
    const target = document.createElement("div");
    target.id = "logical-grid";
    target.style.cssText = "position:fixed;inset:0;z-index:9999;background:white";
    document.body.append(target);
    const report = useMachReport();
    const fixtureWindow = window as FixtureWindow;
    let currentPlan = plan;
    fixtureWindow.__gridNavigation = report;
    fixtureWindow.__reloadGrid = async () => {
      const [first, ...remaining] = plan.pages;
      currentPlan = { ...plan, pages: [{ ...first!, pageHeightMm: 146 }, ...remaining] };
      await report.reload();
    };
    createApp({ render: () => h(ReportPreview, {
      ref: report.ref, reportId: "fixture", fetcher: async () => currentPlan, height: "100vh", refresh: { retainPrevious: true },
      interaction: { freezeHeaders: true, frozenColumns: 1 }, showExport: false, showPrint: false, showPdfWindow: false
    }) }).mount(target);
  }, splitTables);
  const root = page.locator("#logical-grid");
  await expect(root.getByRole("grid", { name: splitTables ? "乙班明细" : "电炉实绩记录" })).toBeAttached();
  await root.getByRole("button", { name: "100%", exact: true }).click();
}

test("跨页窗口保留键盘入口，从当前可见页继续操作", async ({ page }) => {
  await mountGrid(page);
  const root = page.locator("#logical-grid"), viewport = root.locator(".mrp-body");
  async function scrollToPage21(): Promise<void> {
    await viewport.evaluate((element, top) => { element.scrollTop = top; }, scrollTopInPage21);
    await expect(root.locator('[data-page="1"]')).toHaveCount(0);
    await expect(root.locator(".mrp-pageinfo")).toHaveText("21 / 30");
  }
  async function expectEntry(): Promise<void> {
    await page.keyboard.press("ArrowDown");
    await expect(root.locator('[data-page="21"] td:focus')).toHaveCount(1);
    expect(await viewport.evaluate(element => element.scrollTop)).toBe(scrollTopInPage21);
  }
  await scrollToPage21();
  await viewport.focus();
  await expectEntry();
  expect(await page.evaluate(() => (window as FixtureWindow).__gridNavigation.focusCell({ pageIndex: 0, componentIndex: 1, rowIndex: 0, columnIndex: 0 }))).toBe(true);
  await expect(root.locator('[data-page="1"] td:focus')).toHaveText("Heat-0");
  await scrollToPage21();
  await expect(viewport).toBeFocused();
  expect(await page.evaluate(() => (window as FixtureWindow).__gridNavigation.getSelection()?.focus.pageIndex)).toBe(0);
  await expectEntry();
});

test("逻辑表保留整表计数、跨页索引和合并表头说明", async ({ page, browserName }) => {
  await mountGrid(page);
  const root = page.locator("#logical-grid"), grid = root.getByRole("grid", { name: "电炉实绩记录", exact: true });
  await expect(grid).toHaveCount(1);
  await expect(grid).toHaveAttribute("aria-rowcount", "242");
  await expect(grid).toHaveAttribute("aria-colcount", "3");
  await expect(root.getByRole("columnheader", { name: "炉号", exact: true })).toHaveCount(1);
  if (browserName === "chromium") {
    const session = await page.context().newCDPSession(page);
    try {
      await expect.poll(async () => {
        const { nodes } = await session.send("Accessibility.getFullAXTree");
        const lookup = new Map(nodes.map(node => [node.nodeId, node]));
        const logical = nodes.find(node => node.role?.value === "grid" && node.name?.value === "电炉实绩记录");
        const body = nodes.find(node => node.role?.value === "gridcell" && node.name?.value === "Heat-0");
        let owner = body;
        while (owner && owner.nodeId !== logical?.nodeId) owner = owner.parentId ? lookup.get(owner.parentId) : undefined;
        return { ownsRowGroups: !!owner && (logical?.childIds?.length ?? 0) > 1, description: body?.description?.value };
      }).toEqual({ description: "冶炼信息 / 炉号", ownsRowGroups: true });
    } finally { await session.detach(); }
  }
  await expect(root.getByRole("gridcell", { name: "Heat-0", exact: true }).locator("..")).toHaveAttribute("aria-rowindex", "3");
  const target = { pageIndex: 20, componentIndex: 1, rowIndex: 0, columnIndex: 1 };
  expect(await page.evaluate(address => (window as FixtureWindow).__gridNavigation.focusCell(address), target)).toBe(true);
  await expect(root.locator('[data-page="21"] td:focus')).toHaveText("Grade-160");
  const laterCell = root.getByRole("gridcell", { name: "Grade-160", exact: true });
  await expect(laterCell).toHaveAttribute("aria-colindex", "2");
  await expect(laterCell.locator("..")).toHaveAttribute("aria-rowindex", "163");
  await expect(grid).toHaveAttribute("aria-rowcount", "242");
  await expect(root.getByRole("columnheader", { name: "炉号", exact: true })).toHaveCount(1);
});

test("局部结构刷新保留复用页的行组归属", async ({ page }) => {
  await mountGrid(page, true);
  const root = page.locator("#logical-grid"), firstGrid = root.getByRole("grid", { name: "甲班明细" });
  const secondGrid = root.getByRole("grid", { name: "乙班明细" });
  const secondPage = root.locator('[data-page="2"] > .mr-page');
  const originalPage = await secondPage.evaluateHandle(element => element);
  const originalFirstGrid = await firstGrid.evaluateHandle(element => element);
  const secondRowGroups = await secondPage.getByRole("rowgroup").evaluateAll(groups => groups.map(group => group.id).join(" "));
  expect(secondRowGroups.split(" ")).toHaveLength(9);
  await expect(secondGrid).toHaveAttribute("aria-owns", secondRowGroups);

  await page.evaluate(() => (window as FixtureWindow).__reloadGrid());

  await expect.poll(() => firstGrid.evaluate((element, previous) => element !== previous, originalFirstGrid)).toBe(true);
  expect(await secondPage.evaluate((element, previous) => element === previous, originalPage)).toBe(true);
  await expect(secondGrid).toHaveAttribute("aria-owns", secondRowGroups);
  await expect(secondGrid).toHaveAttribute("aria-rowcount", "10");
  await expect(secondPage.getByRole("gridcell", { name: "Heat-0" })).toHaveAccessibleDescription("冶炼信息 / 炉号");
});
