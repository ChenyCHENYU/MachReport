import { expect, test, type Locator, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { RenderPlan } from "../packages/mach-report/src/schema/render-plan";
import type { PdfExporter } from "../packages/mach-report/src/vue/pdf-exporter";

const defaultExporterPath = `/@fs${fileURLToPath(new URL("../packages/mach-report/src/vue/pdf-exporter.ts", import.meta.url))}`;
const packageRequire = createRequire(new URL("../packages/mach-report/package.json", import.meta.url));
const { PDFDocument } = packageRequire("pdf-lib") as typeof import("../packages/mach-report/node_modules/pdf-lib");
const sampleText = "Output recovery sample";

async function mountOutputPreview(page: Page, scenario: "network" | "chunk" | "fidelity", format: "pdf" | "xlsx" = "pdf") {
  await page.goto("http://localhost:8610");
  await expect(page.getByText("产品出库单")).toBeVisible();
  await page.evaluate(async ({ scenario, format, sampleText, defaultExporterPath }) => {
    const source = await fetch("/src/main.ts").then(response => response.text());
    const vuePath = source.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    const previewPath = source.match(/from ["']([^"']*mach-report\/src\/vue\/index\.ts[^"']*)["']/)?.[1];
    if (!vuePath || !previewPath) throw new Error("Missing example runtime URLs");
    const { createApp, h } = await import(vuePath) as typeof import("vue");
    const { ReportPreview, machReportPlugin } = await import(previewPath) as typeof import("../packages/mach-report/src/vue/index");
    const target = document.createElement("div");
    target.id = "output-recovery-preview";
    target.style.cssText = "position:fixed;inset:16px;z-index:9999";
    document.body.append(target);
    const text = scenario === "fidelity" ? "钢" : sampleText;
    const plan: RenderPlan = {
      schemaVersion: "output-recovery",
      pages: [{ pageWidthMm: 120, pageHeightMm: 80, components: [
        { kind: "text", leftMm: 8, topMm: 10, widthMm: 104, heightMm: 18, text }
      ] }]
    };
    const application = createApp({ render: () => h(ReportPreview, {
      reportId: "output-recovery", height: "100%", toolbar: { exportFormats: [format] },
      output: { fidelity: "strict" }, exportExecution: { mode: "local" }, showPdfWindow: false
    }) });
    let exporter: PdfExporter | undefined;
    if (format === "pdf" && scenario !== "fidelity") {
      const { createDefaultPdfExporter } = await import(defaultExporterPath) as typeof import("../packages/mach-report/src/vue/pdf-exporter");
      const defaultExporter = createDefaultPdfExporter({ fontUrl: "" });
      let attempts = 0;
      exporter = async (...args) => {
        target.dataset.exportAttempts = String(++attempts);
        if (scenario === "network" && attempts === 1) throw Object.assign(new Error("Temporary transport failure"), { code: "ECONNRESET" });
        return defaultExporter(...args);
      };
    }
    application.use(machReportPlugin, { pdfFontUrl: "", fetcher: async () => plan, pdfExporter: exporter });
    application.mount(target);
  }, { scenario, format, sampleText, defaultExporterPath });
  const root = page.locator("#output-recovery-preview");
  await expect(root.getByText(scenario === "fidelity" ? "钢" : sampleText, { exact: true })).toBeVisible();
  return root;
}

async function startExport(root: Locator, formatLabel = "PDF") {
  await root.getByRole("button", { name: "导出", exact: true }).click();
  await root.getByRole("menuitem", { name: `导出 ${formatLabel}`, exact: true }).click();
}

test("PDF 网络失败保留当前预览，手动重试生成真实 PDF", async ({ page }) => {
  const root = await mountOutputPreview(page, "network");
  await startExport(root);
  await expect(root.getByRole("alert")).toContainText("导出暂时失败，请稍后重试。");
  const retry = root.getByRole("button", { name: "重试导出", exact: true });
  await expect(retry).toBeVisible();
  await expect(root).toHaveAttribute("data-export-attempts", "1");
  await expect(root.getByText(sampleText, { exact: true })).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent("download"), retry.click()]);
  expect(download.suggestedFilename()).toBe("mach-report.pdf");
  const stream = await download.createReadStream(), chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getPage(0).getWidth()).toBeCloseTo(120 * 72 / 25.4, 5);
  await expect(root).toHaveAttribute("data-export-attempts", "2");
  await expect(retry).toHaveCount(0);
});

for (const [format, label] of [["pdf", "PDF"], ["xlsx", "Excel"]] as const) {
  test(`${label} 动态导出模块加载失败时只由用户决定是否刷新`, async ({ page }) => {
    const root = await mountOutputPreview(page, "chunk", format);
    const failedImports: string[] = [];
    await page.route(url => url.pathname.endsWith(`/mach-report/src/${format}.ts`), route => {
      failedImports.push(route.request().url());
      return route.abort("failed");
    });
    const navigations: string[] = [];
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });

    await startExport(root, label);
    await expect(root.getByRole("alert")).toContainText("导出组件加载失败，页面资源可能已更新。");
    await expect(root.getByText(sampleText, { exact: true })).toBeVisible();
    await expect(root.getByRole("button", { name: "重试导出", exact: true })).toHaveCount(0);
    expect(failedImports).toHaveLength(1);
    expect(navigations).toEqual([]);

    await root.getByRole("button", { name: "刷新页面", exact: true }).click();
    await expect(root).toHaveCount(0);
    await expect(page.getByText("产品出库单")).toBeVisible();
    expect(navigations).toHaveLength(1);
  });
}

test("严格保真失败显示诊断且不给出重试或刷新动作", async ({ page }) => {
  const root = await mountOutputPreview(page, "fidelity");
  const downloads: string[] = [];
  page.on("download", download => downloads.push(download.suggestedFilename()));
  await startExport(root);

  await expect(root.getByRole("alert")).toContainText("当前格式存在已知内容降级");
  await expect(root.getByRole("button", { name: "重试导出", exact: true })).toHaveCount(0);
  await expect(root.getByRole("button", { name: "刷新页面", exact: true })).toHaveCount(0);
  await expect(root.getByText("钢", { exact: true })).toBeVisible();
  expect(downloads).toEqual([]);
});
