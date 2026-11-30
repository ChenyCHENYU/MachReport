import { expect, test } from "@playwright/test";

type ReceiptFixture = Window & { __receipt: { saves: number; reads: number; wider: boolean } };

test("写入已确认而修订列重排超限时，仅重新读取并恢复编辑", async ({ page }) => {
  await page.goto("http://localhost:8610");
  await expect(page.getByText("产品出库单")).toBeVisible();
  const revision = "released-" + "2026".repeat(10);
  await page.evaluate(async revision => {
    const entry = await fetch("/src/main.ts").then(response => response.text());
    const vueUrl = entry.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    const reportUrl = entry.match(/from ["']([^"']*mach-report\/src\/vue\/index\.ts[^"']*)["']/)?.[1];
    if (!vueUrl || !reportUrl) throw new Error("Missing demo module URLs");
    const { createApp, h } = await import(vueUrl) as typeof import("vue");
    const { ReportPreview, createReportSource, createTableTemplate } = await import(reportUrl) as typeof import("../packages/mach-report/src/vue/index");
    const fixture = { saves: 0, reads: 0, wider: false };
    (window as ReceiptFixture).__receipt = fixture;
    const detail = [{ id: "HEAT-A", note: "before", rev: "r1" }, { id: "HEAT-B", note: "other", rev: "r1" }];
    const reportId = "receipt-recovery";
    const fetcher = createReportSource({ [reportId]: {
      template: () => createTableTemplate({
        paper: { widthMm: fixture.wider ? 152 : 100, heightMm: 44 },
        margins: { marginLeftMm: 4, marginRightMm: 4, marginTopMm: 4, marginBottomMm: 4 },
        columns: [
          { field: "id", header: "炉号", widthMm: 22 },
          { field: "note", header: "备注", widthMm: 38 },
          { field: "rev", header: "修订号", widthMm: fixture.wider ? 68 : 24 }
        ],
        listOptions: { rowKey: "id", revisionField: "rev", rowHeightMm: 8 }
      }),
      load: () => { fixture.reads++; return { detail }; }
    } }, { maxPages: 1 });
    const target = document.createElement("div");
    target.id = "receipt-recovery";
    target.style.cssText = "position:fixed;inset:0;z-index:9999";
    document.body.append(target);
    createApp({ render: () => h(ReportPreview, {
      reportId, fetcher, height: "100vh", showExport: true, showPrint: false, showPdfWindow: false,
      editable: {
        requireSource: true,
        saveBatch: () => {
          fixture.saves++;
          detail[0]!.note = "accepted";
          for (const row of detail) row.rev = revision;
          return { revision };
        }
      }
    }) }).mount(target);
  }, revision);

  const root = page.locator("#receipt-recovery");
  const oldNote = root.getByRole("gridcell", { name: "before", exact: true });
  const editor = root.getByRole("textbox", { name: "编辑单元格", exact: true });
  await oldNote.dblclick();
  await editor.fill("accepted");
  await editor.press("Enter");
  const stale = root.locator(".mrp-stale-snapshot");
  await expect(stale).toContainText("修改已保存");
  await expect(oldNote).toBeVisible();
  await expect(root.getByRole("button", { name: "导出", exact: true })).toBeDisabled();
  await oldNote.dblclick();
  await expect(editor).toHaveCount(0);

  const retry = stale.getByRole("button", { name: "重试", exact: true });
  await retry.click();
  await expect.poll(() => page.evaluate(() => (window as ReceiptFixture).__receipt.reads)).toBe(2);
  await expect(retry).toBeEnabled();
  await expect(stale).toContainText("修改已保存");
  await page.evaluate(() => { (window as ReceiptFixture).__receipt.wider = true; });
  await retry.click();
  await expect(stale).toHaveCount(0);
  await expect(root.getByRole("gridcell", { name: revision, exact: true })).toHaveCount(2);
  await expect(root.getByRole("button", { name: "导出", exact: true })).toBeEnabled();
  await root.getByRole("gridcell", { name: "accepted", exact: true }).dblclick();
  await expect(editor).toBeVisible();
  await editor.press("Escape");
  expect(await page.evaluate(() => (window as ReceiptFixture).__receipt)).toEqual({ saves: 1, reads: 3, wider: true });
});
