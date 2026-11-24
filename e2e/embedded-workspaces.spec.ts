import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

async function mountEmbedded(page: Page, width: number, kind: "preview" | "designer") {
  await page.goto("http://localhost:8610");
  await expect(page.getByText("产品出库单")).toBeVisible();
  const coreUrl = `/@fs${fileURLToPath(new URL("../packages/mach-report/src/index.ts", import.meta.url))}`;
  const designerUrl = `/@fs${fileURLToPath(new URL("../packages/mach-report/src/designer.ts", import.meta.url))}`;
  await page.evaluate(async ({ width, kind, coreUrl, designerUrl }) => {
    const source = await fetch("/src/main.ts").then(response => response.text());
    const vueUrl = source.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    const previewUrl = source.match(/from ["']([^"']*mach-report\/src\/vue\/index\.ts[^"']*)["']/)?.[1];
    if (!vueUrl || !previewUrl) throw new Error("Missing example runtime URLs");
    const { createApp, h } = await import(vueUrl) as typeof import("vue");
    const { createTableTemplate, defineReportTemplate, paginateTemplate } = await import(coreUrl) as typeof import("../packages/mach-report/src/index");
    const columns = Array.from({ length: 12 }, (_, index) => ({ field: `field${index}`, header: `指标 ${index}`, widthMm: 25 }));
    const template = createTableTemplate({ title: "嵌入工作区", columns, layout: "wide" });
    const datasets = { detail: [Object.fromEntries(columns.map((column, index) => [column.field, index]))] };
    const target = document.createElement("div"); target.id = "embedded-fixture";
    target.style.cssText = `position:fixed;left:48px;top:40px;width:${width}px;height:720px;z-index:9999`;
    document.body.append(target);
    let render: () => ReturnType<typeof h>;
    if (kind === "preview") {
      const { ReportPreview } = await import(previewUrl) as typeof import("../packages/mach-report/src/vue/index");
      const { plan } = paginateTemplate(template, datasets);
      render = () => h(ReportPreview, { reportId: "embedded", fetcher: async () => plan, height: "100%" });
    } else {
      const { ReportTemplateEditor } = await import(designerUrl) as typeof import("../packages/mach-report/src/designer");
      const modelValue = defineReportTemplate({ id: "embedded", name: "嵌入工作区", revision: "1", template });
      render = () => h(ReportTemplateEditor, { modelValue, datasets });
    }
    const application = createApp({ render });
    const { machReportPlugin, defineMachReportConfig } = await import(previewUrl) as typeof import("../packages/mach-report/src/vue/index");
    // This fixture inspects geometry and menus without requesting a PDF. Font failures have dedicated regressions.
    application.use(machReportPlugin, { config: defineMachReportConfig({ defaults: { pdfFontUrl: "" } }) });
    application.mount(target);
  }, { width, kind, coreUrl, designerUrl });
  const root = page.locator("#embedded-fixture");
  await expect(root.locator(".mrp-page-holder").first()).toBeVisible();
  return root;
}

for (const width of [500, 700, 900]) {
  test(`大屏内${width}px预览的目录保持宿主边界，搜索与键盘可用`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const root = await mountEmbedded(page, width, "preview");
    const body = root.locator(".mrp-body"), before = (await body.boundingBox())!;
    await root.getByRole("button", { name: "内容搜索", exact: true }).click();
    const input = root.getByRole("textbox", { name: "内容搜索", exact: true });
    await expect(input).toBeFocused(); await input.fill("指标 11");
    await expect(root.locator(".mrp-search-count")).toHaveText("1/1");
    const after = (await body.boundingBox())!;
    if (width > 720) expect(after.y).toBe(before.y);
    else expect(after.y).toBeGreaterThan(before.y);
    await input.press("Enter"); await input.press("Escape");
    await expect(root.getByRole("button", { name: "内容搜索", exact: true })).toBeFocused();
    await root.getByRole("button", { name: /^字段目录/ }).click();
    const panel = root.getByRole("dialog", { name: "字段目录", exact: true }), bounds = (await panel.boundingBox())!, host = (await root.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(host.x + 7);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(host.x + host.width - 7);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(host.y + host.height - 7);
    const search = panel.getByRole("combobox", { name: "搜索列名或字段", exact: true });
    await search.fill("field11"); await expect(panel.getByRole("option")).toHaveCount(1);
    await search.press("Enter"); await expect(panel).toHaveCount(0);
    await root.getByRole("button", { name: "导出", exact: true }).click();
    const exports = (await root.getByRole("menu", { name: "导出", exact: true }).boundingBox())!;
    expect(exports.x).toBeGreaterThanOrEqual(host.x + 7);
    expect(exports.x + exports.width).toBeLessThanOrEqual(host.x + host.width - 7);
    await root.getByRole("menuitem").first().press("Escape");
    const geometry = await root.evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth }));
    expect(geometry.scroll).toBeLessThanOrEqual(geometry.width);
    expect(errors).toEqual([]);
    await root.screenshot({ path: info.outputPath(`embedded-preview-${width}.png`) });
  });

  test(`大屏内${width}px设计器按容器排布属性与画布`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const root = await mountEmbedded(page, width, "designer");
    const panel = (await root.locator(".mr-designer-inspector").boundingBox())!, preview = (await root.locator(".mr-designer-preview").boundingBox())!;
    if (width <= 620) {
      expect(preview.y).toBeGreaterThanOrEqual(panel.y + panel.height - 1);
      expect(preview.width).toBeGreaterThan(width - 4);
    } else {
      expect(preview.x).toBeGreaterThanOrEqual(panel.x + panel.width - 1);
      expect(preview.width).toBeGreaterThan(300);
    }
    expect(preview.height).toBeGreaterThan(200);
    await root.getByRole("button", { name: "添加内容", exact: true }).click();
    const menu = root.getByRole("dialog", { name: "添加到当前版面", exact: true });
    const menuBox = (await menu.boundingBox())!, hostBox = (await root.boundingBox())!;
    expect(menuBox.x).toBeGreaterThanOrEqual(hostBox.x + 7);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(hostBox.x + hostBox.width - 7);
    await menu.getByRole("button", { name: "关闭添加内容", exact: true }).click();
    await root.getByRole("tab", { name: "模板", exact: true }).click();
    await expect(root.getByLabel("模板名称", { exact: true })).toBeVisible();
    const geometry = await root.evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth }));
    expect(geometry.scroll).toBeLessThanOrEqual(geometry.width);
    await root.screenshot({ path: info.outputPath(`embedded-designer-${width}.png`) });
  });

  test(`大屏内${width}px标签工作台保留预览并按容器收敛上下文`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto("http://localhost:8610/labels.html");
    const root = page.locator(".mr-label-studio");
    await expect(root.locator(".mrp-page-holder").first()).toBeVisible();
    await root.evaluate((element, width) => { (element as HTMLElement).style.cssText += `;position:fixed;left:48px;top:40px;width:${width}px;height:720px;z-index:9999`; }, width);
    const context = (await root.locator(".mr-label-context").boundingBox())!, main = (await root.locator(".mr-label-main").boundingBox())!;
    if (width <= 700) {
      expect(main.y).toBeGreaterThanOrEqual(context.y + context.height - 1);
      const cards = root.locator(".mr-label-presets > button");
      await expect(cards).toHaveCount(3);
      for (const card of await cards.all()) {
        const bounds = (await card.boundingBox())!;
        expect(bounds.y).toBeGreaterThanOrEqual(context.y);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(context.y + context.height - 2);
        const visible = await card.evaluate(element => {
          const bounds = element.getBoundingClientRect(), target = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
          return target === element || element.contains(target);
        });
        expect(visible).toBe(true);
      }
    }
    else expect(main.x).toBeGreaterThanOrEqual(context.x + context.width - 1);
    expect(main.height).toBeGreaterThan(300);
    await root.getByRole("button", { name: "设计标签", exact: true }).click();
    await expect(root.locator(".mr-canvas-paper")).toBeVisible();
    const designer = (await root.locator(".mr-designer").boundingBox())!;
    expect(designer.width).toBeGreaterThan(width - 4);
    await root.getByRole("button", { name: "打印预览", exact: true }).click();
    await expect(root.locator(".mrp-page-holder").first()).toBeVisible();
    await root.screenshot({ path: info.outputPath(`embedded-labels-${width}.png`) });
  });
}

test("短宿主菜单覆盖本地表面且首尾项仍可键盘访问", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const root = await mountEmbedded(page, 500, "preview");
  await root.evaluate(element => { (element as HTMLElement).style.height = "240px"; });
  await root.getByRole("button", { name: "导出", exact: true }).press("ArrowDown");
  const menu = root.getByRole("menu", { name: "导出", exact: true });
  const bounds = (await menu.boundingBox())!, host = (await root.boundingBox())!;
  expect(bounds.height).toBeGreaterThan(100);
  expect(bounds.y).toBeGreaterThanOrEqual(host.y + 7);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(host.y + host.height - 7);
  const first = menu.getByRole("menuitem").first(), last = menu.getByRole("menuitem").last();
  await expect(first).toBeFocused(); await expect(first).toBeInViewport({ ratio: 1 });
  await first.press("End"); await expect(last).toBeFocused(); await expect(last).toBeInViewport({ ratio: 1 });
  await last.press("Escape"); await expect(menu).toHaveCount(0);
  await expect(root.getByRole("button", { name: "导出", exact: true })).toBeFocused();
});
