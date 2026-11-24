import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { expect, test, type Locator } from "@playwright/test";

const packageRequire = createRequire(new URL("../packages/mach-report/package.json", import.meta.url));
const { PDFDocument } = packageRequire("pdf-lib");

async function acceptAdditionalPage(root: Locator): Promise<void> {
  const confirmation = root.getByRole("alertdialog", { name: "需要新增一个版面", exact: true });
  if (await confirmation.isVisible())
    await confirmation.getByRole("button", { name: "新增版面并添加", exact: true }).click();
}

test("industrial labels render real symbols, switch records and export physical-size PDF", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://localhost:8610/labels.html");
  await expect(page.locator(".mrp-page-holder").first()).toContainText("S304H3");
  const image = page.locator('.mrp-page-holder img[src^="data:image/png;base64,"]').first();
  await expect(image).toBeVisible();
  expect(await image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 100)).toBe(true);
  await expect(page.locator("[role=alert]")).toHaveCount(0);
  await expect(page.locator(".mrp-record-navigation")).toContainText("MR26010001");
  await expect(page.getByRole("button", { name: "字段目录", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "下一条记录", exact: true }).click();
  await expect(page.locator(".mrp-record-navigation")).toContainText("MR26010002");
  await expect(page.locator(".mrp-pageinfo")).toContainText("3 / 4");
  await page.getByRole("button", { name: "上一条记录", exact: true }).click();
  await page.getByRole("button", { name: "150%", exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath("industrial-label-preview.png"), fullPage: true });
  await page.getByRole("combobox", { name: "预览记录", exact: true }).selectOption("single");
  await page.getByRole("spinbutton", { name: "记录序号", exact: true }).fill("2");
  await expect(page.locator(".mrp-page-holder").first()).toContainText("S316LS");
  await expect(page.locator(".mrp-page-holder").first().getByText("0", { exact: true })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出", exact: true }).click();
  await page.getByRole("menuitem", { name: "导出 PDF", exact: true }).click();
  const artifact = await download;
  const target = testInfo.outputPath("material-label.pdf");
  await artifact.saveAs(target);
  const pdf = await PDFDocument.load(await readFile(target));
  expect(pdf.getPageCount()).toBe(2);
  expect(pdf.getPage(0).getWidth()).toBeCloseTo(80 * 72 / 25.4, 5);
  expect(pdf.getPage(0).getHeight()).toBeCloseTo(55 * 72 / 25.4, 5);
  await expect(page.locator("[role=alert]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("label designer edits actual paper, binding and symbols through undo and saved templates", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://localhost:8610/labels.html");
  await page.getByRole("button", { name: "设计标签", exact: true }).click();
  await expect(page.getByRole("tab", { name: "组件", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "字段", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "操作指引", exact: true }).click();
  await page.getByRole("button", { name: /加图表、二维码或条码/ }).click();
  await expect(page.locator(".mr-canvas-sheet-info")).toContainText("80 × 55 mm");
  await expect(page.locator(".mr-canvas-ruler.is-horizontal")).toBeVisible();
  await page.getByRole("tab", { name: "模板", exact: true }).click();
  await page.getByRole("combobox", { name: "纸张规格", exact: true }).selectOption("label-100-60");
  await expect(page.locator(".mr-canvas-sheet-info")).toContainText("100 × 60 mm");
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(page.getByLabel("纸宽（mm）", { exact: true })).toHaveValue("80");
  await page.getByLabel("版面名称", { exact: true }).fill("产品追溯标签");
  await page.getByLabel("版面名称", { exact: true }).press("Tab");
  await page.getByRole("button", { name: "复制版面", exact: true }).click();
  await expect(page.locator(".mr-page-list > button")).toHaveCount(3);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(page.locator(".mr-page-list > button")).toHaveCount(2);
  await expect(page.locator('.mr-page-list > button[aria-pressed="true"]')).toContainText("产品追溯标签");
  await page.getByRole("tab", { name: "组件", exact: true }).click();
  const codes = page.getByRole("button", { name: /^组件 \d+ · 二维码(?: · |$)/ });
  await expect(codes.first()).toBeVisible();
  const previousCodes = await codes.count();
  await page.getByRole("button", { name: "添加内容", exact: true }).click();
  await page.getByRole("dialog", { name: "添加到当前版面", exact: true })
    .getByRole("button", { name: /^二维码/ }).click();
  await acceptAdditionalPage(page.locator(".mr-label-editor"));
  await expect(page.getByLabel("绑定字段", { exact: true })).toHaveValue("heat");
  await expect(page.locator(".mr-canvas-component.is-selected .mr-canvas-code")).toContainText("DEMO2601");
  const insertedPage = Number(await page.locator(".mr-label-editor")
    .getByRole("combobox", { name: "页", exact: true }).inputValue());
  await page.getByRole("button", { name: "打印预览", exact: true }).click();
  const insertedCode = page.locator(".mr-label-main > .mach-report-preview .mrp-page-holder")
    .nth(insertedPage).locator('img[src^="data:image/png;base64,"]');
  await expect(insertedCode).toBeVisible();
  expect(await insertedCode.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 100)).toBe(true);
  await expect(page.locator(".mr-label-main > .mach-report-preview [role=alert]")).toHaveCount(0);
  await page.getByRole("button", { name: "设计标签", exact: true }).click();
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(codes).toHaveCount(previousCodes);
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(page.getByRole("button", { name: "保存草稿", exact: true })).toBeDisabled();
  await expect(page.locator(".mr-designer-mode")).toHaveCount(0);
  await page.getByRole("button", { name: "打印预览", exact: true }).click();
  await expect(page.locator('.mr-label-main > .mach-report-preview img[src^="data:image/png;base64,"]').first()).toBeVisible();
  await expect(page.locator(".mr-label-main > .mach-report-preview [role=alert]")).toHaveCount(0);
  await page.getByRole("button", { name: "设计标签", exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath("industrial-label-designer.png"), fullPage: true });
  expect(errors).toEqual([]);
});

test("label workspace and design fit narrow screens", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 680, height: 900 });
  await page.goto("http://localhost:8610/labels.html");
  await expect(page.locator(".mrp-page-holder").first()).toContainText("S304H3");
  await expect(page.getByRole("combobox", { name: "预览记录", exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "预览记录", exact: true }).selectOption("single");
  await page.getByRole("spinbutton", { name: "记录序号", exact: true }).fill("2");
  await expect(page.locator(".mrp-page-holder").first()).toContainText("S316LS");
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "设计标签", exact: true }).click();
  await page.getByRole("tab", { name: "模板", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "纸张规格", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("industrial-label-narrow.png"), fullPage: true });
});

test("label preview saves valid edits without an implicit discard and preserves renamed datasets", async ({ page }) => {
  await page.goto("http://localhost:8610/labels.html");
  await page.getByRole("button", { name: "设计标签", exact: true }).click();
  await page.getByRole("tab", { name: "模板", exact: true }).click();
  const copies = page.getByLabel("每条记录份数", { exact: true });
  await copies.fill("2"); await copies.press("Tab");
  await expect(page.locator(".mr-label-count")).toHaveText("2 条记录 → 8 张标签");
  const dataset = page.getByRole("combobox", { name: "记录数据集", exact: true });
  await dataset.fill("renamed"); await dataset.press("Tab");
  await expect(page.locator(".mr-designer .mr-canvas-paper")).toBeVisible();
  await expect(page.locator(".mr-designer-mode")).toHaveCount(0);
  await expect(page.locator(".mr-designer [role=alert]")).toHaveCount(0);
  await page.getByRole("button", { name: "打印预览", exact: true }).click();
  await expect(page.getByRole("button", { name: "丢弃修改并继续", exact: true })).toHaveCount(0);
  await expect(page.locator(".mr-label-count")).toHaveText("2 条记录 → 8 张标签");
  await expect(page.locator(".mrp-pageinfo")).toContainText("1 / 8");
  await expect(page.locator(".mrp-page-holder").first()).toContainText("S304H3");
});


test("label preview preserves insertion history across save and return without a second mode switch", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://localhost:8610/labels.html");
  await page.getByRole("button", { name: "设计标签", exact: true }).click();
  await expect(page.locator(".mr-designer-mode")).toHaveCount(0);
  const editor = page.locator(".mr-label-editor");
  await editor.getByRole("button", { name: "添加内容", exact: true }).click();
  const menu = editor.getByRole("dialog", { name: "添加到当前版面", exact: true });
  await menu.getByRole("button", { name: /^业务字段/ }).click();
  const fieldSearch = menu.getByRole("textbox", { name: "搜索业务字段", exact: true });
  await expect(fieldSearch).toBeVisible();
  await fieldSearch.fill("产品编号");
  await menu.getByRole("button", { name: /产品编号.*coil/ }).click();
  await acceptAdditionalPage(editor);
  await expect(editor.getByLabel("绑定字段", { exact: true })).toHaveValue("coil");
  await expect(editor.locator(".mr-canvas-component.is-selected")).toContainText("A001");
  await editor.getByRole("button", { name: "添加内容", exact: true }).click();
  await editor.getByRole("dialog", { name: "添加到当前版面", exact: true })
    .getByRole("button", { name: /^说明文字/ }).click();
  await acceptAdditionalPage(editor);
  const text = editor.getByLabel("文本内容", { exact: true });
  await text.fill("复核后可追溯");
  await text.press("Tab");
  await expect(editor.locator(".mr-canvas-component.is-selected")).toContainText("复核后可追溯");
  await page.getByRole("button", { name: "打印预览", exact: true }).click();
  const preview = page.locator(".mr-label-main > .mach-report-preview");
  await expect(preview).toContainText("复核后可追溯");
  await expect(preview).toContainText("A001");
  await page.getByRole("button", { name: "设计标签", exact: true }).click();
  const undo = editor.getByRole("button", { name: "撤销", exact: true });
  const redo = editor.getByRole("button", { name: "重做", exact: true });
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(editor.locator(".mr-canvas-paper")).not.toContainText("复核后可追溯");
  await expect(redo).toBeEnabled();
  await redo.click();
  await expect(editor.locator(".mr-canvas-paper")).toContainText("复核后可追溯");
  await expect(editor.getByRole("button", { name: "保存草稿", exact: true })).toBeDisabled();
  expect(errors).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("label-continuous-editing.png"), fullPage: true });
});

test("保存手工说明后修改品牌保留内容与版面，设计控件保持统一视觉", async ({ page }) => {
  await page.goto("http://localhost:8610/labels.html");
  await page.getByRole("button", { name: "设计标签", exact: true }).click();
  const editor = page.locator(".mr-label-editor");
  await expect(editor.locator(".mr-canvas-paper")).toBeVisible();
  for (const selector of [".mr-insert-trigger", ".mr-designer-guide > button"]) {
    const control = editor.locator(selector);
    await expect(control).toHaveCSS("border-top-style", "solid");
    await expect(control).toHaveCSS("border-radius", "6px");
    await expect(control).toHaveCSS("font-size", "12px");
  }
  await editor.getByRole("button", { name: "添加内容", exact: true }).click();
  await editor.getByRole("dialog", { name: "添加到当前版面", exact: true })
    .getByRole("button", { name: /^说明文字/ }).click();
  await acceptAdditionalPage(editor);
  const text = editor.getByLabel("文本内容", { exact: true });
  await text.fill("客户要求的复核说明");
  await text.press("Tab");
  const selectedPage = await editor.getByRole("combobox", { name: "页", exact: true }).inputValue();
  await page.getByRole("button", { name: "打印预览", exact: true }).click();
  const before = await page.locator(".mr-label-spec").innerText();
  await page.locator(".mr-label-brand summary").click();
  await page.getByRole("textbox", { name: "主标题", exact: true }).fill("客户追溯中心");
  await page.getByRole("button", { name: "更新内容", exact: true }).click();
  await expect(page.locator(".mr-label-rebuild")).toHaveCount(0);
  await expect(page.locator(".mr-label-spec")).toHaveText(before, { useInnerText: true });
  await page.getByRole("button", { name: "设计标签", exact: true }).click();
  await editor.getByRole("combobox", { name: "页", exact: true }).selectOption(selectedPage);
  await expect(editor.locator(".mr-canvas-paper")).toContainText("客户要求的复核说明");
  await editor.getByRole("combobox", { name: "页", exact: true }).selectOption("0");
  await expect(editor.locator(".mr-canvas-paper")).toContainText("客户追溯中心");
});

test("仓储标签明确确认重建后可按原尺寸拼到A4并导出", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://localhost:8610/labels.html");
  await page.locator(".mr-label-presets").getByRole("button", { name: /仓储标签/ }).click();
  await page.getByRole("button", { name: "应用新样式", exact: true }).click();
  await expect(page.locator(".mr-label-rebuild")).toContainText("将替换当前全部版面和手工调整");
  await page.getByRole("button", { name: "继续调整", exact: true }).click();
  await expect(page.locator(".mr-label-spec")).toContainText("80 × 55");
  await page.getByRole("button", { name: "应用新样式", exact: true }).click();
  await page.getByRole("button", { name: "确认重建", exact: true }).click();
  await expect(page.locator(".mr-label-spec")).toContainText("100 × 60");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "设置", exact: true });
  await expect(settings.locator(".mr-label-imposition")).toContainText("1 列 × 4 行");
  await settings.getByRole("checkbox", { name: /A4 标签拼版/ }).check();
  await settings.getByRole("button", { name: "关闭设置", exact: true }).click();
  await expect(page.locator(".mr-label-main > .mach-report-preview .mrp-pageinfo")).toContainText("1 / 1");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出", exact: true }).click();
  await page.getByRole("menuitem", { name: "导出 PDF", exact: true }).click();
  const artifact = await download;
  const target = testInfo.outputPath("warehouse-labels-a4.pdf");
  await artifact.saveAs(target);
  const pdf = await PDFDocument.load(await readFile(target));
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getPage(0).getWidth()).toBeCloseTo(210 * 72 / 25.4, 5);
  expect(pdf.getPage(0).getHeight()).toBeCloseTo(297 * 72 / 25.4, 5);
  await expect(page.locator(".mr-label-main > .mach-report-preview [role=alert]")).toHaveCount(0);
  expect(errors).toEqual([]);
});
