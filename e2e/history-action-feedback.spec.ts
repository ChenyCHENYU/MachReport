import { expect, test } from "@playwright/test";

for (const width of [1920, 1440, 1024]) {
  test(`${width}px 动作说明与撤销重做同步，头部不跳动且窄工作区保持紧凑`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 700 });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.goto("http://localhost:8610/designer.html");
    const root = page.locator(".mr-designer"), bar = root.locator(".mr-designer-bar"), preview = root.locator(".mr-designer-preview");
    await expect(preview).toContainText("000418");
    const undo = root.getByRole("button", { name: "撤销", exact: true });
    const redo = root.getByRole("button", { name: "重做", exact: true });
    const initial = { bar: await bar.boundingBox(), preview: await preview.boundingBox() };
    const size = root.locator('[data-mr-control="column-widthMm"]');
    const original = await size.inputValue();
    await size.fill(String(Number(original) + 3)); await size.press("Tab");
    await expect(undo).toHaveAttribute("title", "撤销列宽修改");
    await expect(undo).toHaveAttribute("aria-description", "撤销列宽修改");
    await undo.click();
    await expect(size).toHaveValue(original);
    await expect(redo).toHaveAttribute("title", "重做列宽修改");
    await redo.click();
    await expect(size).toHaveValue(String(Number(original) + 3));
    const current = { bar: await bar.boundingBox(), preview: await preview.boundingBox() };
    expect(current.bar!.height).toBeCloseTo(initial.bar!.height, 1);
    expect(current.preview!.y).toBeCloseTo(initial.preview!.y, 1);
    const save = root.getByRole("button", { name: "保存草稿", exact: true });
    const saveBox = await save.boundingBox();
    expect(saveBox!.x + saveBox!.width).toBeLessThanOrEqual(current.bar!.x + current.bar!.width);
    const details = undo.locator(".mr-designer-history-detail");
    if ((await root.boundingBox())!.width > 1402) {
      await expect(details).toBeVisible();
      const detailBox = await details.boundingBox();
      expect(detailBox!.width).toBeLessThanOrEqual(70);
      expect(await details.evaluate(element => getComputedStyle(element).textOverflow)).toBe("ellipsis");
      await expect(details).toHaveCSS("opacity", "1");
      const [detailColor, buttonColor] = await details.evaluate(element => [getComputedStyle(element).color, getComputedStyle(element.parentElement!).color]);
      expect(detailColor).toBe(buttonColor);
    } else await expect(details).toBeHidden();
    await page.screenshot({ path: info.outputPath("history-actions.png"), animations: "disabled", fullPage: true });
    expect(errors).toEqual([]);
  });
}
