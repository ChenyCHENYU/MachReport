import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

test("Tab 提交使当前业务行隐藏时，焦点接到下一行", async ({ page }) => {
  await page.goto("http://localhost:8610");
  await expect(page.getByText("产品出库单")).toBeVisible();
  const coreUrl = `/@fs${fileURLToPath(new URL("../packages/mach-report/src/index.ts", import.meta.url))}`;
  await page.evaluate(async coreUrl => {
    const entry = await fetch("/src/main.ts").then(response => response.text());
    const vueUrl = entry.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    const previewUrl = entry.match(/from ["']([^"']*mach-report\/src\/vue\/index\.ts[^"']*)["']/)?.[1];
    if (!vueUrl || !previewUrl) throw new Error("Missing demo module URLs");
    const { createApp, h } = await import(vueUrl) as typeof import("vue");
    const { ReportPreview } = await import(previewUrl) as typeof import("../packages/mach-report/src/vue/index");
    const { createReportSource, createTableTemplate } = await import(coreUrl) as typeof import("../packages/mach-report/src/index");
    const template = createTableTemplate({
      layout: "wide",
      columns: [{ field: "id", header: "炉号", editable: false }, { field: "qty", header: "重量", valueType: "number" }],
      listOptions: { rowKey: "id", rowVisibleWhen: { field: "qty", op: ">", value: 0 } }
    });
    const reportId = "filtered", detail = [{ id: "HEAT-001", qty: 2 }, { id: "HEAT-002", qty: 3 }];
    const fetcher = createReportSource({ [reportId]: { template, datasets: { detail } } });
    const root = document.createElement("div");
    root.id = "filter-workflow";
    root.style.cssText = "position:fixed;inset:0;z-index:9999";
    document.body.append(root);
    createApp({ render: () => h(ReportPreview, { reportId, fetcher, editable: true, height: "100vh" }) }).mount(root);
  }, coreUrl);
  const root = page.locator("#filter-workflow");
  await root.getByRole("gridcell", { name: "2", exact: true }).dblclick();
  const editor = root.getByRole("textbox", { name: "编辑单元格", exact: true });
  await editor.fill("0");
  await editor.press("Tab");
  await expect(root.getByRole("gridcell", { name: "HEAT-001", exact: true })).toHaveCount(0);
  await expect(root.getByRole("gridcell", { name: "HEAT-002", exact: true })).toBeFocused();
});
