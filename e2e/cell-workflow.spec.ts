import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import type { MachReportHandle } from "../packages/mach-report/src/vue/controller";
import type { RenderPlan, ReportEditBatch } from "../packages/mach-report/src/index";

interface Fixture { report: MachReportHandle; original: RenderPlan; saves: Array<{ batch: ReportEditBatch; action: string | undefined }>; conflict: boolean; delayMs?: number }
type FixtureWindow = Window & { __mrWorkflow: Fixture };

async function mountWorkflow(page: Page, readonly = false, multiHeader = false, frozenColumns = 1, historySteps = 100): Promise<void> {
  await page.goto("http://localhost:8610");
  await expect(page.getByText("产品出库单")).toBeVisible();
  await page.evaluate(async ({ readonly, multiHeader, frozenColumns, historySteps }) => {
    const source = await fetch("/src/main.ts").then((response) => response.text());
    const vueUrl = source.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    const reportUrl = source.match(/from ["']([^"']*mach-report\/src\/vue\/index\.ts[^"']*)["']/)?.[1];
    if (!vueUrl || !reportUrl) throw new Error("Missing demo module URLs");
    const { createApp, h } = await import(vueUrl) as typeof import("vue");
    const { ReportPreview, useMachReport } = await import(reportUrl) as typeof import("../packages/mach-report/src/vue/index");
    const plan: RenderPlan = { schemaVersion: "fixture", pages: [{ layout: "wide", pageWidthMm: 800, pageHeightMm: 1000, components: [
      { kind: "rect", leftMm: 10, topMm: 10, widthMm: 780, heightMm: 10, style: { backgroundColor: "#e8eff8" }, table: { id: "orders", rowIndex: -1, role: "header", columnKeys: ["qty", "code", "formula", "note"], title: "模拟订单" }, grid: { colWidthsMm: [50, 100, 100, 530], cells: [[{ text: "数量" }, { text: "业务编号" }, { text: "公式" }, { text: "说明" }]] } },
      ...Array.from({ length: 120 }, (_, index) => ({ kind: "rect" as const, leftMm: 10, topMm: 20 + index * 8, widthMm: 780, heightMm: 8, table: { id: "orders", rowIndex: index, role: "body" as const, columnKeys: ["qty", "code", "formula", "note"], source: { datasetId: "orders", rowKey: `R${index + 1}`, revision: 1 } }, grid: { colWidthsMm: [50, 100, 100, 530], cells: [[{ value: index + 2, text: String(index + 2), valueType: "number" as const }, { value: `00${index + 1}`, text: `00${index + 1}` }, { value: 4, text: "4", formula: "A1*2" }, { value: "模拟验收数据", text: "模拟验收数据" }]] } }))
    ] }] };
    if (multiHeader) {
      const header = plan.pages[0]!.components[0]!;
      header.heightMm = 20;
      header.grid!.cells = [[{ text: "模拟多层表头", colSpan: 4 }], header.grid!.cells[0]!];
      plan.pages = [0, 1].map((index) => {
        const row = structuredClone(plan.pages[0]!.components[index + 1]!);
        row.topMm = 30;
        return { layout: "wide", pageWidthMm: 800, pageHeightMm: 100, components: [structuredClone(header), row] };
      });
    }
    const target = document.createElement("div"); target.id = "workflow-fixture"; target.style.cssText = "position:fixed;inset:0;z-index:9999"; document.body.append(target);
    createApp({ setup() {
      const report = useMachReport();
      const fixture: Fixture = { report, original: structuredClone(plan), saves: [], conflict: false };
      (window as FixtureWindow).__mrWorkflow = fixture;
      const editing = { requireSource: true, history: { maxSteps: historySteps }, saveBatch: async (batch: Readonly<ReportEditBatch>, operation: { action?: string }) => {
        fixture.saves.push({ batch: structuredClone(batch), action: operation.action });
        if (fixture.delayMs) await new Promise((resolve) => setTimeout(resolve, fixture.delayMs));
        return fixture.conflict ? { conflicts: [{ message: "模拟版本冲突，请刷新后重试" }] } : { revision: fixture.saves.length + 1 };
      } };
      return () => h(ReportPreview, { ref: report.ref, reportId: "fixture", fetcher: async () => plan, editable: readonly ? false : editing, interaction: { freezeHeaders: true, frozenColumns }, height: "100vh", showExport: false, showPdfWindow: false, showPrint: false, messages: { title: "隔离模拟验收 · 单元格交互" } });
    } }).mount(target);
  }, { readonly, multiHeader, frozenColumns, historySteps });
  await expect(page.locator('#workflow-fixture .mrp-page-holder[data-page="1"]').getByText("业务编号", { exact: true })).toBeVisible();
}

test("只读报表保留表头语义，跨片段 Tab 可达且末格允许离开", async ({ page }) => {
  await mountWorkflow(page, true);
  const root = page.locator("#workflow-fixture");
  await expect(root.getByRole("columnheader")).toHaveCount(4);
  await page.evaluate(async () => {
    const report = (window as FixtureWindow).__mrWorkflow.report;
    const after = document.createElement("button"); after.id = "after-report"; after.textContent = "后续业务操作";
    after.style.cssText = "position:fixed;bottom:0;right:0;z-index:10001";
    document.getElementById("workflow-fixture")!.append(after);
    await report.focusCell({ pageIndex: 0, componentIndex: 1, rowIndex: 0, columnIndex: 3 });
  });
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => (window as FixtureWindow).__mrWorkflow.report.getSelection()?.focus)).toEqual({ pageIndex: 0, componentIndex: 2, rowIndex: 0, columnIndex: 0 });
  await page.evaluate(async () => (window as FixtureWindow).__mrWorkflow.report.focusCell({ pageIndex: 0, componentIndex: 120, rowIndex: 0, columnIndex: 3 }));
  await page.keyboard.press("Tab");
  await expect(page.locator("#after-report")).toBeFocused();
  await page.evaluate(async () => (window as FixtureWindow).__mrWorkflow.report.focusCell({ pageIndex: 0, componentIndex: 0, rowIndex: 0, columnIndex: 0 }));
  await page.keyboard.press("Shift+Tab");
  await expect(root.locator(".mrp-body")).toBeFocused();
});

test("末格按 Escape 返回单元格，提交后 Tab 进入下一个可用控件", async ({ page }) => {
  await mountWorkflow(page);
  const root = page.locator("#workflow-fixture");
  await page.evaluate(async () => {
    const after = document.createElement("button");
    after.id = "after-cell-save";
    after.textContent = "后续填报控件";
    const unavailable = document.createElement("button");
    unavailable.disabled = true;
    document.querySelector("#workflow-fixture .mrp-body")!.after(unavailable, after);
    await (window as FixtureWindow).__mrWorkflow.report.focusCell({ pageIndex: 0, componentIndex: 120, rowIndex: 0, columnIndex: 3 });
  });
  const cell = root.locator(".mrp-cell-focus");
  await cell.press("F2");
  const editor = root.getByRole("textbox", { name: "编辑单元格", exact: true });
  await editor.fill("取消的内容");
  await editor.press("Escape");
  await expect(cell).toBeFocused();
  await expect(cell).toHaveText("模拟验收数据");
  await cell.press("F2");
  await editor.fill("已保存");
  await editor.press("Tab");
  await expect(root.getByRole("button", { name: "后续填报控件", exact: true })).toBeFocused();
  await expect(root.locator(".mrp-cell-modified")).toContainText("已保存");
  expect(await page.evaluate(() => (window as FixtureWindow).__mrWorkflow.saves.length)).toBe(1);
});

test("搜索支持重新聚焦、Enter导航、Esc退出且忽略IME确认", async ({ page }) => {
  await mountWorkflow(page, true);
  const root = page.locator("#workflow-fixture");
  await root.locator(".mrp-body").focus();
  await page.keyboard.press("Control+f");
  const input = root.getByRole("textbox", { name: "内容搜索", exact: true });
  await expect(input).toBeFocused();
  await input.fill("模拟验收数据");
  await expect(root.locator(".mrp-search-count")).toHaveText("1/120");
  await input.evaluate((element) => element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })));
  await expect(root.locator(".mrp-search-count")).toHaveText("1/120");
  await input.press("Enter");
  await expect(root.locator(".mrp-search-count")).toHaveText("2/120");
  await input.press("Shift+Enter");
  await expect(root.locator(".mrp-search-count")).toHaveText("1/120");
  await root.locator(".mrp-body").focus();
  await page.keyboard.press("Control+f");
  await expect(input).toBeFocused();
  await input.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(root.getByRole("button", { name: "内容搜索", exact: true })).toBeFocused();
});

test("缩略图是可键盘激活的具名页按钮", async ({ page }) => {
  await mountWorkflow(page, true);
  const root = page.locator("#workflow-fixture");
  await root.getByRole("button", { name: "缩略图", exact: true }).click();
  const thumbnail = root.getByRole("button", { name: "缩略图 · 1 / 1", exact: true });
  await thumbnail.focus();
  await thumbnail.press("Enter");
  await expect(thumbnail).toBeFocused();
  await expect(thumbnail).toHaveAttribute("aria-current", "page");
});

test("保存失败不会打开设置并把编辑器焦点留在弹窗后方", async ({ page }) => {
  await mountWorkflow(page);
  const root = page.locator("#workflow-fixture");
  await page.evaluate(() => { const fixture = (window as FixtureWindow).__mrWorkflow; fixture.conflict = true; fixture.delayMs = 150; });
  await root.locator('[data-mr-component-index="1"] td[data-mr-column-index="0"]').dblclick();
  const editor = root.getByRole("textbox", { name: "编辑单元格", exact: true });
  await editor.fill("12");
  await root.getByRole("button", { name: "设置", exact: true }).click();
  await expect(root.locator(".mrp-export-error")).toContainText("模拟版本冲突");
  await expect(root.getByRole("dialog")).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveAttribute("aria-invalid", "true");
});

test("多层重复表头不覆盖首行数据，跨页选区复制与粘贴保持业务身份", async ({ page }) => {
  await mountWorkflow(page, false, true);
  const root = page.locator("#workflow-fixture");
  await root.locator('[data-page="1"] [data-mr-component-index="1"] td[data-mr-column-index="0"]').click();
  await page.keyboard.press("Shift+ArrowDown");
  expect(await page.evaluate(() => (window as FixtureWindow).__mrWorkflow.report.getSelection()?.focus)).toEqual({ pageIndex: 1, componentIndex: 1, rowIndex: 0, columnIndex: 0 });
  await page.keyboard.press("Shift+ArrowRight");
  expect(await page.evaluate(() => (window as FixtureWindow).__mrWorkflow.report.copySelection())).toBe("2\t001\r\n3\t002");
  expect(await page.evaluate(() => (window as FixtureWindow).__mrWorkflow.report.pasteSelection("8\t008\r\n9\t009"))).toBe(true);
  expect(await page.evaluate(() => (window as FixtureWindow).__mrWorkflow.saves[0]!.batch.edits.map((edit) => edit.source?.rowKey))).toEqual(["R1", "R1", "R2", "R2"]);
  expect(await page.evaluate(() => (window as FixtureWindow).__mrWorkflow.report.getPlan()!.pages[0]!.components[0]!.grid!.cells.map((row) => row.map((cell) => cell?.text)))).toEqual([["模拟多层表头"], ["数量", "业务编号", "公式", "说明"]]);
});

test("真实键盘选区、矩形粘贴、原子校验、保存型撤销及冲突反馈", async ({ page }) => {
  await mountWorkflow(page);
  const root = page.locator("#workflow-fixture");
  const first = root.locator('[data-mr-component-index="1"] td[data-mr-column-index="0"]');
  await first.click();
  await page.keyboard.press("Shift+ArrowRight");
  await expect(root.locator(".mrp-cell-selected")).toHaveCount(2);
  expect(await page.evaluate(() => (window as FixtureWindow).__mrWorkflow.report.copySelection())).toBe("2\t001");
  await first.evaluate((element) => {
    const data = new DataTransfer(); data.setData("text/plain", "8\t0008\r\n9\t0009");
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
    // Firefox ignores clipboardData in the synthetic constructor; native events carry it.
    Object.defineProperty(event, "clipboardData", { value: data });
    element.dispatchEvent(event);
  });
  await expect(root.locator(".mrp-cell-modified")).toHaveCount(4);
  expect(await page.evaluate(() => (window as FixtureWindow).__mrWorkflow.saves[0]?.batch.edits.map((edit) => edit.source?.rowKey))).toEqual(["R1", "R1", "R2", "R2"]);
  await root.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(root.locator(".mrp-cell-modified")).toHaveCount(0);
  expect(await page.evaluate(() => (window as FixtureWindow).__mrWorkflow.saves.at(-1)?.action)).toBe("undo");
  await root.getByRole("button", { name: "重做", exact: true }).click();
  await expect(root.locator(".mrp-cell-modified")).toHaveCount(4);
  await page.evaluate(() => { (window as FixtureWindow).__mrWorkflow.conflict = true; });
  await root.getByRole("button", { name: "恢复来源值", exact: true }).click();
  await expect(root.locator(".mrp-conflicts")).toContainText("模拟版本冲突");
  await expect(root.locator(".mrp-cell-modified")).toHaveCount(4);
  await page.evaluate(() => { (window as FixtureWindow).__mrWorkflow.conflict = false; });
  await root.getByRole("button", { name: "恢复来源值", exact: true }).click();
  await expect(root.locator(".mrp-cell-modified")).toHaveCount(0);
  await first.dblclick();
  const editor = root.getByRole("textbox", { name: "编辑单元格", exact: true });
  await editor.fill("12"); await editor.press("Tab");
  await expect(root.locator(".mrp-cell-focus")).toContainText("001");
  await expect(root.locator(".mrp-cell-modified")).toHaveCount(1);
  expect(await page.evaluate(() => (window as FixtureWindow).__mrWorkflow.original.pages[0]!.components[1]!.grid!.cells[0]![0]!.value)).toBe(2);
});

test("宽表冻结表头和身份列仅作用屏幕，关闭后恢复原几何", async ({ page }, testInfo) => {
  await mountWorkflow(page);
  const root = page.locator("#workflow-fixture");
  const viewport = root.locator(".mrp-body");
  const before = await page.evaluate(() => JSON.stringify((window as FixtureWindow).__mrWorkflow.report.getPlan()));
  await viewport.evaluate((element) => { element.scrollLeft = 400; element.scrollTop = 160; });
  await expect.poll(async () => { const cell = await root.locator('[data-mr-component-index="0"] td[data-mr-column-index="0"]').boundingBox(); const view = await viewport.boundingBox(); return Math.abs(cell!.y - view!.y) < 2; }).toBe(true);
  const header = await root.locator('[data-mr-component-index="0"] td[data-mr-column-index="0"]').boundingBox();
  const bounds = await viewport.boundingBox();
  expect(header!.x).toBeGreaterThanOrEqual(bounds!.x - 2);
  expect(header!.x).toBeLessThan(bounds!.x + 4);
  expect(header!.y).toBeGreaterThanOrEqual(bounds!.y - 2);
  expect(header!.y).toBeLessThan(bounds!.y + 4);
  expect(await page.evaluate(() => JSON.stringify((window as FixtureWindow).__mrWorkflow.report.getPlan()))).toBe(before);
  await testInfo.attach("screen-only-frozen-panes.png", { body: await page.screenshot(), contentType: "image/png" });
  await root.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = root.getByRole("dialog", { name: "设置", exact: true });
  await dialog.getByRole("checkbox", { name: "冻结表头", exact: true }).uncheck();
  await dialog.getByRole("spinbutton", { name: "冻结前列", exact: true }).fill("0");
  await dialog.getByRole("spinbutton", { name: "冻结前列", exact: true }).press("Tab");
  await page.keyboard.press("Escape");
  await expect.poll(async () => root.locator('[data-mr-component-index="0"]').evaluate((element) => getComputedStyle(element).transform)).toBe("none");
  await expect(root.locator(".mrp-cell-frozen")).toHaveCount(0);
});


test("冻结列滚动不逐格重置，透明格有不透底背景并保留真实单元格编辑", async ({ page }) => {
  await mountWorkflow(page);
  const root = page.locator("#workflow-fixture"), viewport = root.locator(".mrp-body");
  await viewport.evaluate(element => { element.scrollLeft = 600; element.scrollTop = 120; });
  const frozen = root.locator('[data-mr-component-index="8"] td[data-mr-column-index="0"]');
  await expect(frozen).toHaveClass(/mrp-cell-frozen/);
  const original = await frozen.evaluate(element => element.textContent);
  expect(await frozen.evaluate(element => getComputedStyle(element, "::before").backgroundColor)).toBe("rgb(255, 255, 255)");
  const result = await page.evaluate(async () => {
    const viewport = document.querySelector<HTMLElement>("#workflow-fixture .mrp-body")!;
    const root = document.querySelector<HTMLElement>("#workflow-fixture")!;
    const observer = new MutationObserver(() => {}); observer.observe(root, { attributes: true, subtree: true });
    for (const x of [640, 700, 820, 950, 720, 640, 500, 400]) {
      viewport.scrollLeft = x;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    }
    const records = observer.takeRecords(); observer.disconnect();
    return records.filter(record => record.target instanceof HTMLTableCellElement && ["style", "class"].includes(record.attributeName!)).length;
  });
  expect(result).toBe(0);
  expect(await frozen.textContent()).toBe(original);
  await frozen.dblclick(); await expect(root.getByRole("textbox", { name: "编辑单元格", exact: true })).toBeVisible();
});


test("冻结两列在scroll事件处理前已经原生固定，100%与150%连续横滑不漂移", async ({ page }) => {
  await mountWorkflow(page, false, false, 2);
  const root = page.locator("#workflow-fixture");
  for (const zoom of ["100%", "150%"]) {
    await root.getByRole("button", { name: zoom, exact: true }).click();
    await expect(root.locator(".mrp-cell-frozen").first()).toHaveCSS("position", "sticky");
    // Force the layout read in the same task as each scroll. Waiting for a scroll listener
    // would hide the one-frame drift caused by JS reverse translation.
    const positions = await page.evaluate(() => {
      const viewport = document.querySelector<HTMLElement>("#workflow-fixture .mrp-body")!;
      const cell = viewport.querySelector<HTMLElement>('[data-mr-component-index="8"] td[data-mr-column-index="0"]')!;
      return [400, 600, 950, 720, 1280, 400].map(left => {
        viewport.scrollLeft = left;
        const second = viewport.querySelector<HTMLElement>('[data-mr-component-index="8"] td[data-mr-column-index="1"]')!;
        return { left: cell.getBoundingClientRect().left - viewport.getBoundingClientRect().left, text: cell.textContent,
          secondGap: second.getBoundingClientRect().left - cell.getBoundingClientRect().right };
      });
    });
    for (const position of positions) { expect(Math.abs(position.left), JSON.stringify({ zoom, positions })).toBeLessThan(2); expect(position.text).toBe("9"); expect(Math.abs(position.secondGap)).toBeLessThan(2); }
  }
});

test("选中或尝试编辑时说明公式与结构只读，差异面板可搜索业务字段并返回原行", async ({ page }, testInfo) => {
  await mountWorkflow(page);
  const root = page.locator("#workflow-fixture");
  await page.evaluate(async () => {
    await (window as FixtureWindow).__mrWorkflow.report.focusCell({ pageIndex: 0, componentIndex: 1, rowIndex: 0, columnIndex: 2 });
  });
  await page.keyboard.press("F2");
  await expect(root.locator(".mrp-edit-hint")).toContainText("公式结果");
  await expect(root.locator(".mrp-cell-editor")).toHaveCount(0);
  await page.evaluate(async () => {
    const report = (window as FixtureWindow).__mrWorkflow.report;
    await report.focusCell({ pageIndex: 0, componentIndex: 0, rowIndex: 0, columnIndex: 0 });
  });
  await expect(root.locator(".mrp-edit-hint")).toContainText("结构单元格");
  await page.evaluate(async () => {
    const report = (window as FixtureWindow).__mrWorkflow.report;
    await report.focusCell({ pageIndex: 0, componentIndex: 1, rowIndex: 0, columnIndex: 0 });
    if (!await report.pasteSelection("25")) throw new Error("Fixture edit failed");
  });
  await expect(root.locator(".mrp-edit-hint")).toContainText("可编辑");
  await root.locator(".mrp-changes-trigger").click();
  const review = root.getByRole("dialog", { name: "修改明细", exact: true });
  await expect(review).toBeVisible();
  await review.getByRole("searchbox").fill("数量 R1");
  await expect(review.locator("ol li")).toHaveCount(1);
  const accessibility = await new AxeBuilder({ page }).include("#workflow-fixture").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(accessibility.violations.map(issue => ({ id: issue.id, impact: issue.impact, targets: issue.nodes.map(node => node.target) }))).toEqual([]);
  await testInfo.attach("cell-review-accessibility.json", { body: JSON.stringify(accessibility, null, 2), contentType: "application/json" });
  await page.screenshot({ path: testInfo.outputPath("cell-review-experience.png"), animations: "disabled" });
  await review.getByRole("button", { name: "数量 · R1", exact: true }).click();
  await expect(root.locator("td.mrp-cell-focus")).toHaveText("25");
  await expect(review).toHaveCount(0);
});

test("撤销达到保留范围仍完整保留净差异和事件，恢复来源值继续原子保存", async ({ page }) => {
  await mountWorkflow(page, false, false, 1, 3);
  const result = await page.evaluate(async () => {
    const fixture = (window as FixtureWindow).__mrWorkflow;
    const report = fixture.report;
    await report.focusCell({ pageIndex: 0, componentIndex: 1, rowIndex: 0, columnIndex: 0 });
    for (const value of [5, 6, 7, 8]) if (!await report.pasteSelection(String(value))) throw new Error("Fixture edit failed");
    const eventCount = report.getChanges().length;
    const undo = [];
    for (let index = 0; index < 4; index++) undo.push(await report.undo());
    const difference = report.getDifferences()[0];
    return { eventCount, undo, difference, action: fixture.saves.at(-1)?.action };
  });
  expect(result.eventCount).toBe(4);
  expect(result.undo).toEqual([true, true, true, false]);
  expect(result.difference).toMatchObject({ previousValue: 2, value: 5, source: { rowKey: "R1", field: "qty" } });
  expect(result.action).toBe("undo");
  await expect(page.locator("#workflow-fixture .mrp-history-limited")).toContainText("当前修改与来源差异仍完整保留");
  const restored = await page.evaluate(async () => {
    const fixture = (window as FixtureWindow).__mrWorkflow;
    const success = await fixture.report.restoreChanges();
    return { success, count: fixture.report.getDifferences().length, events: fixture.report.getChanges().length, action: fixture.saves.at(-1)?.action };
  });
  expect(restored).toEqual({ success: true, count: 0, events: 8, action: "restore" });
});
