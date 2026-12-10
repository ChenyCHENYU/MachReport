import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const defaultExporterModule = `/@fs${fileURLToPath(new URL("../packages/mach-report/src/vue/pdf-exporter.ts", import.meta.url))}`;
type FontPersistencePage = Window & { fontPersistenceProbe: { held: boolean; result?: string; release?(): void } };

test.describe("PDF 前端直出", () => {
  test("冷字体的 IndexedDB 持久写回执仍被延迟时，PDF 可以先完成", async ({ page }) => {
    await page.goto("http://localhost:8610");
    await page.evaluate(async (module) => {
      const { createDefaultPdfExporter } = await import(module);
      const host = window as unknown as FontPersistencePage;
      const state = host.fontPersistenceProbe = { held: false } as FontPersistencePage["fontPersistenceProbe"];
      const fontWrites = new WeakSet<IDBTransaction>();
      const openCursor = IDBObjectStore.prototype.openCursor;
      IDBObjectStore.prototype.openCursor = function(...args: Parameters<IDBObjectStore["openCursor"]>) {
        if (this.name === "fonts" && this.transaction.db.name === "mach-report-fonts") fontWrites.add(this.transaction);
        return openCursor.apply(this, args);
      };
      const complete = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, "oncomplete")!;
      Object.defineProperty(IDBTransaction.prototype, "oncomplete", { ...complete, set(listener) {
        complete.set!.call(this, !fontWrites.has(this) || !listener ? listener : (event: Event) => {
          state.held = true;
          state.release = () => { state.held = false; listener.call(this, event); };
        });
      } });
      const exporter = createDefaultPdfExporter({ fontUrl: "/fonts/mach-report-demo.otf?cache-path-check=1" });
      const plan = { schemaVersion: "font-persistence-test", pages: [{ pageWidthMm: 80, pageHeightMm: 40, components: [{
        kind: "text", leftMm: 4, topMm: 4, widthMm: 72, heightMm: 20, text: "S316LS", style: { fontSize: 12, letterSpacing: 1 }
      }] }] };
      void exporter(plan, () => undefined).then(
        (bytes: Uint8Array) => { state.result = new TextDecoder().decode(bytes.subarray(0, 5)); },
        (error: unknown) => { state.result = String(error); }
      );
    }, defaultExporterModule);
    try {
      await expect.poll(() => page.evaluate(() => (window as unknown as FontPersistencePage).fontPersistenceProbe.held)).toBe(true);
      await expect.poll(() => page.evaluate(() => (window as unknown as FontPersistencePage).fontPersistenceProbe.result)).toBe("%PDF-");
      expect(await page.evaluate(() => (window as unknown as FontPersistencePage).fontPersistenceProbe.held)).toBe(true);
    } finally { await page.evaluate(() => (window as unknown as FontPersistencePage).fontPersistenceProbe.release?.()); }
  });

  test("点击导出 PDF 触发下载且为合法 PDF", async ({ page }) => {
    await page.goto("http://localhost:8610");
    await expect(page.getByText("产品出库单")).toBeVisible({ timeout: 10000 });

    const downloadPromise = page.waitForEvent("download", { timeout: 30000 });
    await page.getByRole("button", { name: "导出 PDF（前端直出）" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("mach-report.pdf");

    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }
    const buffer = Buffer.concat(chunks);
    expect(buffer.length).toBeGreaterThan(5000);
    expect(buffer.subarray(0, 5).toString()).toBe("%PDF-");
  });

  test("预览工具栏导出真正的 Excel 工作簿", async ({ page }) => {
    test.setTimeout(90000);
    await page.goto("http://localhost:8610");
    await expect(page.getByText("产品出库单")).toBeVisible({ timeout: 10000 });
    const downloadPromise = page.waitForEvent("download", { timeout: 70000 });
    await page.getByRole("button", { name: "导出", exact: true }).click();
    await page.getByRole("menuitem", { name: "导出 Excel", exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("mach-report.xlsx");
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const buffer = Buffer.concat(chunks);
    expect(buffer.length).toBeGreaterThan(1000);
    expect(buffer.subarray(0, 2).toString()).toBe("PK");
  });

  test("PDF 窗口打开 PDF 文件而非 HTML 打印页", async ({ page }) => {
    await page.goto("http://localhost:8610");
    await expect(page.getByText("产品出库单")).toBeVisible({ timeout: 10000 });
    const popupPromise = page.waitForEvent("popup");
    await page.getByRole("button", { name: "PDF 窗口" }).click();
    const popup = await popupPromise;
    const viewer = popup.locator('iframe[title="PDF 预览"]');
    await expect(viewer).toHaveAttribute("src", /^blob:/, { timeout: 30000 });
    const url = await viewer.getAttribute("src");
    const result = await page.evaluate(async (url) => {
      const response = await fetch(url);
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { type: response.headers.get("content-type"), magic: String.fromCharCode(...bytes.slice(0, 5)) };
    }, url!);
    expect(result.type).toContain("application/pdf");
    expect(result.magic).toBe("%PDF-");
    await popup.close();
  });
});
