import { expect, test, type Locator, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import type { MachReportMessages } from "../packages/mach-report/src/vue/config";
import type { TemplateEditorMessages } from "../packages/mach-report/src/designer/messages";
import type { DesignerInsertMessages } from "../packages/mach-report/src/designer/insertion-messages";

const copies = {
  zh: {
    title: "生产实绩与材料追溯报表", search: "查找报表中的内容", thumbnails: "页面缩略图导航", columnDirectory: "报表业务字段目录",
    columnSearch: "搜索业务字段名称或编码", fitWidth: "适应当前可用宽度", exportMenu: "下载报表文件", print: "打印当前报表", pdfWindow: "在独立窗口查看 PDF",
    settings: "报表显示与操作设置", settingsGeneral: "阅读显示选项", settingsTools: "常用操作工具", settingsAdvanced: "高级分析选项", settingsClose: "关闭报表设置",
    settingsLocal: "这些设置仅作用于当前报表预览，业务权限继续由宿主控制。", settingsReset: "恢复报表默认设置",
    editor: { name: "业务模板名称", heading: "业务报表模板设计", fieldsSection: "业务字段配置", componentSection: "内容组件设计", templateSection: "模板与版式设置", toolsSection: "数据与检查工具", advancedSection: "高级模板配置", save: "保存当前模板草稿", undo: "撤销上一步操作", redo: "恢复上一步操作" },
    insertion: { add: "添加报表内容", title: "添加内容到当前报表版面", close: "关闭内容添加面板", text: "标题、备注或说明文字", textHint: "添加可编辑的标题与业务说明", image: "业务图片与品牌标识", imageHint: "上传 PNG 或 JPEG 作为报表内容" },
  },
  en: {
    title: "Production report overview", search: "Find report content", thumbnails: "Page thumbnails", columnDirectory: "Business field directory",
    columnSearch: "Search field name or business code", fitWidth: "Fit available width", exportMenu: "Download report", print: "Print this report", pdfWindow: "Open PDF window",
    settings: "Report appearance settings", settingsGeneral: "Reading options", settingsTools: "Report tools", settingsAdvanced: "Advanced analysis", settingsClose: "Close report settings",
    settingsLocal: "Preferences apply to this preview. Business permissions remain controlled by the host application.", settingsReset: "Restore report defaults",
    editor: { name: "Template name", heading: "Business report designer", fieldsSection: "Business fields", componentSection: "Content components", templateSection: "Template options", toolsSection: "Data and review tools", advancedSection: "Advanced settings", save: "Save template draft", undo: "Undo previous action", redo: "Redo previous action" },
    insertion: { add: "Add report content", title: "Add content to this report page", close: "Close content panel", text: "Headings and explanatory text", textHint: "Add an editable title or business note", image: "Images and brand identity", imageHint: "Upload a PNG or JPEG report image" },
  },
} satisfies Record<string, Partial<MachReportMessages> & { editor: Partial<TemplateEditorMessages>; insertion: Partial<DesignerInsertMessages> }>;
type Copy = typeof copies.zh | typeof copies.en;
type Fixture = { magnify(): { elements: number; ratio: number }; destroy(): void };
declare global { interface Window { __longCopyFixture: Fixture } }

async function mountLongCopy(page: Page, width: number, kind: "preview" | "designer", copy: Copy) {
  await page.goto("http://localhost:8610");
  await expect(page.getByText("产品出库单")).toBeVisible();
  const coreUrl = `/@fs${fileURLToPath(new URL("../packages/mach-report/src/index.ts", import.meta.url))}`;
  const designerUrl = `/@fs${fileURLToPath(new URL("../packages/mach-report/src/designer.ts", import.meta.url))}`;
  await page.evaluate(async ({ width, kind, copy, coreUrl, designerUrl }) => {
    const source = await fetch("/src/main.ts").then(response => response.text());
    const vueUrl = source.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    const previewUrl = source.match(/from ["']([^"']*mach-report\/src\/vue\/index\.ts[^"']*)["']/)?.[1];
    if (!vueUrl || !previewUrl) throw new Error("Missing example runtime URLs");
    const { createApp, h } = await import(vueUrl) as typeof import("vue");
    const { createTableTemplate, defineReportTemplate, paginateTemplate } = await import(coreUrl) as typeof import("../packages/mach-report/src/index");
    const { ReportPreview, machReportPlugin, defineMachReportConfig } = await import(previewUrl) as typeof import("../packages/mach-report/src/vue/index");
    const { ReportTemplateEditor } = await import(designerUrl) as typeof import("../packages/mach-report/src/designer");
    const columns = Array.from({ length: 8 }, (_, index) => ({ field: `field${index}`, header: `Metric ${index}`, widthMm: 25 }));
    const template = createTableTemplate({ title: "Production report", columns, layout: "wide" });
    const datasets = { detail: [Object.fromEntries(columns.map((column, index) => [column.field, index]))] };
    const target = document.createElement("div"); target.id = "long-copy-fixture";
    target.style.cssText = `position:fixed;left:40px;top:40px;width:${width}px;height:850px;z-index:9999`;
    document.body.append(target);
    const { plan } = paginateTemplate(template, datasets);
    const modelValue = defineReportTemplate({ id: "long-copy", name: "Production report", revision: "1", template });
    const render = kind === "preview"
      ? () => h(ReportPreview, { reportId: "long-copy", fetcher: async () => plan, height: "100%" })
      : () => h(ReportTemplateEditor, { modelValue, datasets, messages: copy.editor, insertionMessages: copy.insertion,
        save: async (document: import("../packages/mach-report/src/index").ReportTemplateDocument) => {
          const revision = String(Number(document.revision) + 1);
          target.dataset.savedRevision = revision;
          return { ...document, revision };
        },
      });
    const application = createApp({ render });
    application.use(machReportPlugin, { config: defineMachReportConfig({ defaults: { pdfFontUrl: "", messages: copy } }) });
    application.mount(target);
    const original = new WeakMap<HTMLElement, { font: string; line: string }>();
    window.__longCopyFixture = {
      magnify() {
        // 200% UI text only. Restore all prior overrides before one computed-style pass;
        // absolute doubled values avoid inherited/recursive multiplication. Paper geometry is unchanged.
        const elements = [target, ...target.querySelectorAll<HTMLElement>("*")].filter(element => element instanceof HTMLElement && !element.closest(".mrp-page-holder,.mr-canvas-paper"));
        for (const element of elements) {
          const previous = original.get(element);
          if (previous) { element.style.fontSize = previous.font; element.style.lineHeight = previous.line; }
          else original.set(element, { font: element.style.fontSize, line: element.style.lineHeight });
        }
        const sizes = elements.map(element => { const style = getComputedStyle(element); return { font: Number.parseFloat(style.fontSize), line: Number.parseFloat(style.lineHeight) }; });
        elements.forEach((element, index) => {
          const size = sizes[index]!;
          if (Number.isFinite(size.font)) element.style.fontSize = `${size.font * 2}px`;
          if (Number.isFinite(size.line)) element.style.lineHeight = `${size.line * 2}px`;
        });
        const button = target.querySelector<HTMLElement>("button")!;
        const before = sizes[elements.indexOf(button)]!.font;
        return { elements: elements.length, ratio: Number.parseFloat(getComputedStyle(button).fontSize) / before };
      },
      destroy() { application.unmount(); target.remove(); },
    };
  }, { width, kind, copy, coreUrl, designerUrl });
  const root = page.locator("#long-copy-fixture");
  await expect(root.locator(".mrp-page-holder").first()).toBeVisible();
  return root;
}
async function magnify(page: Page) {
  const result = await page.evaluate(() => window.__longCopyFixture.magnify());
  expect(result.elements).toBeGreaterThan(10); expect(result.ratio).toBe(2);
}
async function hostFits(root: Locator) {
  const sizes = await root.evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth }));
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.width);
}
async function completeText(control: Locator) {
  const sizes = await control.evaluate(element => ({ width: element.clientWidth, scrollWidth: element.scrollWidth, height: element.clientHeight, scrollHeight: element.scrollHeight }));
  const label = (await control.textContent())?.trim().slice(0, 80) ?? "";
  expect(sizes.scrollWidth, `${label}: text must fit its visible width`).toBeLessThanOrEqual(sizes.width + 1);
  expect(sizes.scrollHeight, `${label}: text must fit its visible height`).toBeLessThanOrEqual(sizes.height + 1);
}
async function usable(control: Locator, root: Locator) {
  await expect(control).toBeVisible();
  const box = (await control.boundingBox())!, host = (await root.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(host.x - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(host.x + host.width + 1);
  expect(box.y).toBeGreaterThanOrEqual(host.y - 1);
  expect(box.y + box.height).toBeLessThanOrEqual(host.y + host.height + 1);
  expect(await control.evaluate(element => {
    const rect = element.getBoundingClientRect(), hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return hit === element || element.contains(hit);
  })).toBe(true);
  if ((await control.textContent())?.trim()) await completeText(control);
}

for (const width of [500, 700, 900]) for (const locale of ["zh", "en"] as const) {
  test(`${width}px ${locale}长文案与200% UI文字：预览操作连续可达`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const copy = copies[locale], root = await mountLongCopy(page, width, "preview", copy);
    await magnify(page);
    // Combine 200% UI text with the public 150% paper preview zoom; this is not native browser zoom.
    const paperZoom = root.getByRole("button", { name: "150%", exact: true });
    await paperZoom.click(); await expect(paperZoom).toHaveAttribute("aria-pressed", "true");
    await magnify(page); await hostFits(root);
    for (const name of [copy.exportMenu, copy.print, copy.pdfWindow]) await usable(root.getByRole("button", { name, exact: true }), root);
    const search = root.getByRole("button", { name: copy.search, exact: true }); await usable(search, root); await search.click();
    await magnify(page);
    const input = root.getByRole("textbox", { name: copy.search, exact: true }); await usable(input, root); await expect(input).toBeFocused();
    await input.fill("Metric 7"); await expect(root.locator(".mrp-search-count")).toHaveText("1/1");
    await input.press("Enter"); await input.press("Escape"); await expect(search).toBeFocused(); await hostFits(root);
    const directory = root.getByRole("button", { name: new RegExp(copy.columnDirectory) }); await usable(directory, root);
    for (let cycle = 0; cycle < 3; cycle++) {
      await directory.click(); await magnify(page);
      const panel = root.getByRole("dialog", { name: copy.columnDirectory, exact: true });
      const field = panel.getByRole("combobox", { name: copy.columnSearch, exact: true }); await usable(field, root); await expect(field).toBeFocused();
      await field.fill("field7"); await field.press("Enter"); await expect(panel).toHaveCount(0); await expect(directory).toBeFocused();
    }
    const settings = root.getByRole("button", { name: copy.settings, exact: true }); await usable(settings, root); await settings.click(); await magnify(page);
    const panel = root.getByRole("dialog", { name: copy.settings, exact: true });
    await usable(panel.getByRole("button", { name: copy.settingsClose, exact: true }), root);
    const tools = panel.getByRole("tab", { name: copy.settingsTools, exact: true }); await tools.click(); await magnify(page);
    for (const tab of await panel.getByRole("tab").all()) await usable(tab, root);
    for (const label of await panel.locator(".mrp-settings-option > span:visible").all()) await completeText(label);
    await panel.getByRole("button", { name: copy.settingsClose, exact: true }).click(); await expect(settings).toBeFocused();
    await hostFits(root); expect(errors).toEqual([]);
    await root.screenshot({ path: info.outputPath(`long-copy-${locale}-${width}-200.png`) });
    await page.evaluate(() => window.__longCopyFixture.destroy()); await expect(root).toHaveCount(0);
  });

  test(`${width}px ${locale}长文案与200% UI文字：设计器插入与主操作可达`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const copy = copies[locale], root = await mountLongCopy(page, width, "designer", copy);
    await magnify(page);
    // Combine 200% UI text with the public 150% paper preview zoom; this is not native browser zoom.
    const paperZoom = root.getByRole("button", { name: "150%", exact: true });
    await paperZoom.click(); await expect(paperZoom).toHaveAttribute("aria-pressed", "true");
    await magnify(page); await hostFits(root);
    const undo = root.getByRole("button", { name: copy.editor.undo, exact: true });
    const redo = root.getByRole("button", { name: copy.editor.redo, exact: true });
    const save = root.getByRole("button", { name: copy.editor.save, exact: true });
    for (const operation of [undo, redo, save, root.locator(".mr-designer-reset")]) await usable(operation, root);
    const add = root.getByRole("button", { name: copy.insertion.add, exact: true }); await usable(add, root); await add.click(); await magnify(page);
    const menu = root.getByRole("dialog", { name: copy.insertion.title, exact: true });
    const close = menu.getByRole("button", { name: copy.insertion.close, exact: true }); await usable(close, root); await close.click(); await expect(add).toBeFocused();
    const fields = root.getByRole("tab", { name: copy.editor.fieldsSection, exact: true }); await fields.focus(); await fields.press("ArrowRight");
    const components = root.getByRole("tab", { name: copy.editor.componentSection, exact: true });
    await expect(components).toBeFocused();
    await magnify(page); await usable(components, root); await hostFits(root);
    await root.getByRole("tab", { name: copy.editor.templateSection, exact: true }).click(); await magnify(page);
    const name = root.getByRole("textbox", { name: copy.editor.name, exact: true });
    await name.fill("Reviewed production report");
    await expect(undo).toBeEnabled(); await usable(undo, root); await undo.click();
    await expect(name).toHaveValue("Production report");
    await expect(redo).toBeEnabled(); await usable(redo, root); await redo.click();
    await expect(name).toHaveValue("Reviewed production report");
    await expect(save).toBeEnabled(); await usable(save, root); await save.click();
    await expect(root).toHaveAttribute("data-saved-revision", "2"); await expect(save).toBeDisabled();
    await magnify(page); await hostFits(root); expect(errors).toEqual([]);
    await root.screenshot({ path: info.outputPath(`long-copy-designer-${locale}-${width}-200.png`) });
    await page.evaluate(() => window.__longCopyFixture.destroy()); await expect(root).toHaveCount(0);
  });
}
