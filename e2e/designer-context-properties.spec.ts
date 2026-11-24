import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import type { ReportTemplateDocument } from "../packages/mach-report/src/index";
import { expectContained, expectReadable } from "./fixtures/visual-contract";
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4XmNQTX79HwAElwJz6kLp8wAAAABJRU5ErkJggg==";
type FixtureWindow = Window & { __contextProperties: { document: ReportTemplateDocument } };
async function mountEditor(page: Page, dark: boolean, withDirectory = false) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("http://localhost:8610"); await expect(page.getByText("产品出库单")).toBeVisible();
  await page.evaluate(async ({ designer, core, dark, png, withDirectory }) => {
    const main = await fetch("/src/main.ts").then(response => response.text());
    const runtime = main.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    if (!runtime) throw new Error("Missing shared Vue runtime");
    const { createApp, h, ref } = await import(runtime) as typeof import("vue");
    const { defineReportTemplate } = await import(core) as typeof import("../packages/mach-report/src/index");
    const { ReportTemplateEditor } = await import(designer) as typeof import("../packages/mach-report/src/designer");
    const themeEntry = "/src/demo-theme.ts";
    const { darkDemoTheme } = await import(themeEntry) as typeof import("../examples/minimal/src/demo-theme");
    const documentValue = ref(defineReportTemplate({ id: "context-properties", name: "材料标识", template: { pages: [{ widthMm: 80, heightMm: 55, components: [
      ...Array.from({ length: 3 }, (_, index) => ({ kind: "text" as const, nid: `text-${index}`, leftMm: 4 + index * 20, topMm: 4 + index * 8, widthMm: 14, heightMm: 5, text: `Text ${index}` })),
      { kind: "image", nid: "logo", leftMm: 4, topMm: 35, widthMm: 20, heightMm: 10, imageData: png },
      { kind: "image", nid: "other-logo", leftMm: 30, topMm: 35, widthMm: 20, heightMm: 10, imageData: png },
      ...(withDirectory ? [{ kind: "list" as const, id: "detail", dataset: "detail", leftMm: 55, topMm: 35, widthMm: 20, header: false, rowHeightMm: 5, columns: [{ field: "id", header: "编号", widthMm: 20 }] }] : []),
    ] }] } }));
    const target = document.createElement("div"); target.id = "context-properties"; target.style.cssText = "position:fixed;inset:12px;z-index:99999;background:white;overflow:hidden"; document.body.append(target);
    (window as FixtureWindow).__contextProperties = { get document() { return documentValue.value; } };
    createApp({ render: () => h(ReportTemplateEditor, { modelValue: documentValue.value, mode: "design", showSave: false, datasets: { detail: [{ id: "H001" }] }, preview: { theme: dark ? darkDemoTheme : {} }, "onUpdate:modelValue": (next: ReportTemplateDocument) => { documentValue.value = next; } }) }).mount(target);
  }, { dark, withDirectory, png: PNG, designer: `/@fs${fileURLToPath(new URL("../packages/mach-report/src/designer.ts", import.meta.url))}`, core: `/@fs${fileURLToPath(new URL("../packages/mach-report/src/index.ts", import.meta.url))}` });
  return page.locator("#context-properties");
}
for (const dark of [false, true]) {
  test(`设计器选区操作与图片属性连续可用，主控件可辨识（${dark ? "深色" : "浅色"}）`, async ({ page }, info) => {
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const root = await mountEditor(page, dark), component = (index: number) => root.locator(`[data-canvas-component="${index}"]`);
    await component(0).click({ position: { x: 4, y: 4 } });
    await expect(root.getByRole("combobox", { name: "对齐选区" })).toHaveCount(0);
    await expect(root.getByRole("button", { name: "水平等距", exact: true })).toHaveCount(0);
    const lock = root.getByRole("button", { name: "锁定组件", exact: true });
    await expect(lock).toHaveCSS("border-top-style", "solid"); await expect(lock).toHaveCSS("border-top-width", "1px");
    await expectReadable(lock); await expectContained(lock, root.locator(".mr-designer-inspector"));
    const lockBox = await lock.boundingBox(); expect(lockBox!.height).toBeGreaterThanOrEqual(26); expect(lockBox!.height).toBeLessThanOrEqual(34);
    await lock.click();
    await component(1).click({ position: { x: 4, y: 4 }, modifiers: ["Control"] });
    const align = root.getByRole("combobox", { name: "对齐选区" });
    await expect(align).toBeDisabled(); await expect(root.locator(".mr-canvas-arrange-reason")).toContainText("解锁");
    await component(2).click({ position: { x: 4, y: 4 }, modifiers: ["Control"] });
    await expect(align).toBeEnabled(); await expect(root.getByRole("button", { name: "水平等距", exact: true })).toBeDisabled();
    await expect(root.locator(".mr-canvas-arrange-reason")).toContainText("3");
    await align.selectOption("left");
    expect(await page.evaluate(() => (window as FixtureWindow).__contextProperties.document.template.pages[0]!.components.slice(0, 3).map(item => item.leftMm))).toEqual([4, 24, 24]);
    await root.getByRole("button", { name: "撤销", exact: true }).click();
    expect(await page.evaluate(() => (window as FixtureWindow).__contextProperties.document.template.pages[0]!.components.slice(0, 3).map(item => item.leftMm))).toEqual([4, 24, 44]);
    await component(3).click({ position: { x: 4, y: 4 } });
    const thumbnail = root.locator(".mr-image-thumbnail img");
    await expect.poll(() => thumbnail.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(1);
    await expect(root.locator(".mr-image-information")).toContainText("PNG · 1 × 1 px");
    await expect(root.locator(".mr-image-source textarea")).toHaveCount(0);
    const source = root.locator(".mr-image-source");
    await source.locator("summary").click(); await expect(source.locator("textarea")).toHaveValue(PNG);
    await source.locator("summary").click(); await expect(source.locator("textarea")).toHaveCount(0);
    const replacement = await page.evaluate(() => { const canvas = document.createElement("canvas"); canvas.width = 4; canvas.height = 3; const context = canvas.getContext("2d")!; context.fillStyle = "#2563eb"; context.fillRect(0, 0, 4, 3); return canvas.toDataURL(); });
    await root.locator('.mr-image-file-input').setInputFiles({ name: "brand.png", mimeType: "image/png", buffer: Buffer.from(replacement.split(",")[1]!, "base64") });
    await expect(root.locator(".mr-image-information")).toContainText("PNG · 4 × 3 px");
    await expect.poll(() => thumbnail.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(4);
    await root.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(root.locator(".mr-image-information")).toContainText("PNG · 1 × 1 px");
    await root.getByRole("button", { name: "重做", exact: true }).click();
    await expect(root.locator(".mr-image-information")).toContainText("PNG · 4 × 3 px");
    const replace = root.getByRole("button", { name: "替换图片", exact: true });
    await expectContained(replace, root.locator(".mr-designer-inspector")); await expectReadable(replace);
    await root.getByRole("button", { name: "移除图片", exact: true }).click();
    await expect(root.locator(".mr-image-thumbnail img")).toHaveCount(0);
    expect(await page.evaluate(() => { const image = (window as FixtureWindow).__contextProperties.document.template.pages[0]!.components[3]!; if (image.kind !== "image") throw new Error("Expected the image component"); return image.imageData; })).toBeUndefined();
    await root.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(root.locator(".mr-image-information")).toContainText("PNG · 4 × 3 px");
    await root.screenshot({ path: info.outputPath(`designer-image-${dark ? "dark" : "light"}.png`) });
    expect(errors).toEqual([]);
  });
}

for (const destination of ["canvas", "directory", "collapse"] as const) {
  test(`图片来源输入未失焦时切换 ${destination}，原图修改保留且不误写另一组件`, async ({ page }, info) => {
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const root = await mountEditor(page, false, destination === "directory");
    await root.locator('[data-canvas-component="3"]').click({ position: { x: 4, y: 4 } });
    const source = root.locator(".mr-image-source"); await source.locator("summary").click();
    const replacement = await page.evaluate(() => { const canvas = document.createElement("canvas"); canvas.width = 5; canvas.height = 2; const context = canvas.getContext("2d")!; context.fillStyle = "#10b981"; context.fillRect(0, 0, 5, 2); return canvas.toDataURL(); });
    const input = source.locator("textarea"); await input.fill(replacement); await expect(input).toBeFocused();
    // fill dispatches input only. The next real interaction must flush or protect it.
    expect(await page.evaluate(() => { const image = (window as FixtureWindow).__contextProperties.document.template.pages[0]!.components[3]!; if (image.kind !== "image") throw new Error("Expected original image"); return image.imageData; })).toBe(PNG);
    if (destination === "canvas") await root.locator('[data-canvas-component="4"]').click({ position: { x: 4, y: 4 } });
    else if (destination === "directory") {
      await root.getByRole("tab", { name: "字段", exact: true }).click();
      await root.locator(".mr-designer-field-trigger").click();
      await expect(root.locator(".mr-designer-column-row")).toHaveCount(1);
      await root.locator(".mr-designer-column-row button").click();
    } else await source.locator("summary").click();
    const confirmation = root.getByRole("alertdialog"), protectedChange = await confirmation.isVisible();
    if (protectedChange) {
      await confirmation.getByRole("button", { name: "继续编辑", exact: true }).click();
      await expect(input).toHaveValue(replacement);
      await input.press("Tab");
    }
    await expect.poll(() => page.evaluate(() => { const components = (window as FixtureWindow).__contextProperties.document.template.pages[0]!.components; return components.slice(3, 5).map(component => { if (component.kind !== "image") throw new Error("Expected image pair"); return component.imageData; }); })).toEqual([replacement, PNG]);
    if (destination === "collapse") await expect(source.locator("textarea")).toHaveCount(0);
    if (destination === "canvas" && !protectedChange) await expect(root.locator('[data-canvas-component="4"]')).toHaveAttribute("aria-pressed", "true");
    expect(errors).toEqual([]);
    await root.screenshot({ path: info.outputPath(`source-switch-${destination}.png`) });
  });
}

test("设计器字段提交失败时保留原组件与输入，修正后可继续选择", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  const root = await mountEditor(page, false, true);
  await root.locator('[data-canvas-component="5"]').click({ position: { x: 4, y: 4 } });
  await root.getByRole("tab", { name: "组件", exact: true }).click();
  const dataset = root.locator('[data-mr-control="component-dataset"]');
  await dataset.fill("");
  await root.locator('[data-canvas-component="0"]').click({ position: { x: 4, y: 4 } });
  await expect(dataset).toBeFocused(); await expect(dataset).toHaveValue("");
  await expect(root.locator('[data-canvas-component="5"]')).toHaveAttribute("aria-pressed", "true");
  await root.locator('[data-canvas-component="0"]').click({ position: { x: 4, y: 4 } });
  await expect(dataset).toBeFocused(); await expect(dataset).toHaveValue("");
  await expect(root.locator('[data-canvas-component="5"]')).toHaveAttribute("aria-pressed", "true");
  await expect(root.locator('[role="alert"]')).not.toBeEmpty();
  expect(await page.evaluate(() => { const component = (window as FixtureWindow).__contextProperties.document.template.pages[0]!.components[5]!; if (component.kind !== "list") throw new Error("Expected list"); return component.dataset; })).toBe("detail");
  await dataset.fill("detail");
  await root.locator('[data-canvas-component="0"]').click({ position: { x: 4, y: 4 } });
  await expect(root.locator('[data-canvas-component="0"]')).toHaveAttribute("aria-pressed", "true");
  expect(errors).toEqual([]);
});

test("设计器原生数值约束失败不切换目标，修正后不会丢失样式", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  const root = await mountEditor(page, false);
  await root.locator('[data-canvas-component="0"]').click({ position: { x: 4, y: 4 } });
  const font = root.locator('[data-mr-control="component-style-fontSize"]');
  await font.fill("999");
  await root.locator('[data-canvas-component="3"]').click({ position: { x: 4, y: 4 } });
  await expect(font).toBeFocused(); await expect(font).toHaveValue("999");
  await expect(root.locator('[data-canvas-component="0"]')).toHaveAttribute("aria-pressed", "true");
  await font.fill("12");
  await root.locator('[data-canvas-component="3"]').click({ position: { x: 4, y: 4 } });
  await expect(root.locator('[data-canvas-component="3"]')).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => { const component = (window as FixtureWindow).__contextProperties.document.template.pages[0]!.components[0]!; if (component.kind !== "text") throw new Error("Expected text"); return component.style?.fontSize; })).toBe(12);
  expect(errors).toEqual([]);
});
