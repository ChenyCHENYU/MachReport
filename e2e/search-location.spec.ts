import { expect, test, type Page } from "@playwright/test";
import type { MachReportHandle } from "../packages/mach-report/src/vue/controller";
import type { ReportLocateEvent, ReportSearchSnapshot } from "../packages/mach-report/src/vue/search";
import type { GridCell, RenderPlan } from "../packages/mach-report/src/index";

interface Located {
  event: ReportLocateEvent;
  currentMarks: number;
  currentAddress: Record<string, number | undefined> | null;
  visible: boolean;
  geometry: { mark: number[]; viewport: number[]; top: string | null };
}
interface LocationFixture {
  report: MachReportHandle;
  changes: ReportSearchSnapshot[];
  located: Located[];
  plan: RenderPlan;
}
type FixtureWindow = Window & { __searchLocation: LocationFixture };

async function mountLocation(page: Page, standalone = false): Promise<void> {
  await page.goto("http://localhost:8610");
  await expect(page.getByText("产品出库单")).toBeVisible();
  await page.evaluate(async (standalone) => {
    const entry = await fetch("/src/main.ts").then(response => response.text());
    const vueUrl = entry.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    const reportUrl = entry.match(/from ["']([^"']*mach-report\/src\/vue\/index\.ts[^"']*)["']/)?.[1];
    if (!vueUrl || !reportUrl) throw new Error("Missing fixture module URLs");
    const { createApp, h } = await import(vueUrl) as typeof import("vue");
    const { ReportPreview, useMachReport } = await import(reportUrl) as typeof import("../packages/mach-report/src/vue/index");
    const width = 24 * 35;
    const columns = Array.from({ length: 24 }, () => 35);
    function cellContent(row: number, column: number): GridCell {
      if (row === 5 && column === 20 || row === 110 && column === 22) return { richParagraphs: [{ segments: [{ text: "炉批", style: { bold: true } }, { text: "A019", style: { italic: true } }] }] };
      if (row === 6 && column === 20) return { text: "炉批" };
      if (row === 6 && column === 21) return { text: "A019" };
      if (row === 111 && column === 22) return { richParagraphs: [{ segments: [{ text: "炉批" }] }, { segments: [{ text: "A019" }] }] };
      return { text: row === 0 && column === 2 ? "needle · needle" : row === 0 && column === 20 || row === 119 && column === 23 ? "needle" : `${row}:${column}` };
    }
    const plan: RenderPlan = standalone
      ? { schemaVersion: "fixture", pages: [{ layout: "wide", pageWidthMm: width + 20, pageHeightMm: 220, components: [{
        kind: "rect", leftMm: 10, topMm: 10, widthMm: width, heightMm: 200,
        grid: { colWidthsMm: columns, rowHeightsMm: Array.from({ length: 20 }, () => 10), cells: Array.from({ length: 20 }, (_, row) => columns.map((_, column) => ({ text: `R${row}C${column}` }))) }
      }] }] }
      : { schemaVersion: "fixture", pages: [{ layout: "wide", pageWidthMm: width + 20, pageHeightMm: 1022, components: [
        { kind: "text", leftMm: 10, topMm: 4, widthMm: 180, heightMm: 10, text: "隔离模拟验收 · 定位事件" },
        { kind: "rect", leftMm: 10, topMm: 20, widthMm: width, heightMm: 10,
          table: { id: "records", rowIndex: -1, role: "header", columnKeys: columns.map((_, column) => `c${column}`) },
          grid: { colWidthsMm: columns, cells: [columns.map((_, column) => ({ text: column === 2 ? "header-only" : `字段${column}` }))] } },
        ...Array.from({ length: 120 }, (_, row) => ({ kind: "rect" as const, leftMm: 10, topMm: 30 + row * 8 + (row >= 10 ? 12 : 0), widthMm: width, heightMm: 8,
          table: { id: "records", rowIndex: row, role: "body" as const, columnKeys: columns.map((_, column) => `c${column}`), source: { datasetId: "records", rowKey: `R${row + 1}` } },
          grid: { colWidthsMm: columns, cells: [columns.map((_, column) => cellContent(row, column))] }
        })),
        { kind: "text", leftMm: 10, topMm: 112, widthMm: 180, heightMm: 8, text: "same-page-note" }
      ] }, { layout: "wide", pageWidthMm: width + 20, pageHeightMm: 80, components: [
        { kind: "text", leftMm: 10, topMm: 10, widthMm: 160, heightMm: 12, text: "text-only · text-only" }
      ] }] };
    const target = document.createElement("div"); target.id = "search-location-fixture";
    target.style.cssText = "position:fixed;inset:0;z-index:9999;background:white"; document.body.append(target);
    createApp({ setup() {
      const report = useMachReport();
      const fixture: LocationFixture = { report, changes: [], located: [], plan };
      (window as FixtureWindow).__searchLocation = fixture;
      return () => h(ReportPreview, {
        ref: report.ref, reportId: "fixture", fetcher: async () => fixture.plan, height: "100vh",
        interaction: { freezeHeaders: true, frozenColumns: 2 }, showExport: false, showPrint: false, showPdfWindow: false,
        onSearchChange: (state: ReportSearchSnapshot) => fixture.changes.push(structuredClone(state)),
        onLocateComplete: (event: ReportLocateEvent) => {
          const current = target.querySelector<HTMLElement>("mark.mrp-hit-current"), viewport = target.querySelector<HTMLElement>(".mrp-body");
          const component = current?.closest<HTMLElement>("[data-mr-component-index]"), cell = current?.closest<HTMLElement>("td");
          const holder = current?.closest<HTMLElement>("[data-page]");
          const bounds = current?.getBoundingClientRect(), view = viewport?.getBoundingClientRect();
          const top = bounds && document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
          fixture.located.push({ event: structuredClone(event), currentMarks: target.querySelectorAll("mark.mrp-hit-current").length,
            currentAddress: current ? { pageIndex: Number(holder?.dataset.page) - 1, componentIndex: Number(component?.dataset.mrComponentIndex),
              rowIndex: cell ? Number(cell.dataset.mrRowIndex) : undefined, columnIndex: cell ? Number(cell.dataset.mrColumnIndex) : undefined } : null,
            visible: !!bounds && !!view && bounds.width > 0 && bounds.height > 0 && bounds.left >= view.left && bounds.top >= view.top && bounds.right <= view.right && bounds.bottom <= view.bottom && !!top && (current === top || !!current?.contains(top)),
            geometry: { mark: bounds ? [bounds.left, bounds.top, bounds.right, bounds.bottom] : [], viewport: view ? [view.left, view.top, view.right, view.bottom] : [], top: top?.outerHTML.slice(0, 250) ?? null }
          });
        }
      });
    } }).mount(target);
  }, standalone);
  await expect(page.locator("#search-location-fixture .mrp-page-holder table").first()).toBeVisible();
}

test("当前命中地址精确到同格 occurrence，完成事件仅在真实目标可见时发出", async ({ page }, testInfo) => {
  await mountLocation(page);
  const root = page.locator("#search-location-fixture");
  await root.getByRole("button", { name: "100%", exact: true }).click();
  await root.getByRole("button", { name: "内容搜索", exact: true }).click();
  const input = root.getByRole("textbox", { name: "内容搜索", exact: true });
  await input.fill("needle");
  await expect(root.locator(".mrp-search-count")).toHaveText("1/4");
  const addresses = [
    { pageIndex: 0, componentIndex: 2, rowIndex: 0, columnIndex: 2, occurrence: 0 },
    { pageIndex: 0, componentIndex: 2, rowIndex: 0, columnIndex: 2, occurrence: 1 },
    { pageIndex: 0, componentIndex: 2, rowIndex: 0, columnIndex: 20, occurrence: 0 },
    { pageIndex: 0, componentIndex: 121, rowIndex: 0, columnIndex: 23, occurrence: 0 }
  ];
  for (const [matchIndex, address] of addresses.entries()) {
    if (matchIndex) await input.press("Enter");
    await expect(root.locator(".mrp-search-count")).toHaveText(`${matchIndex + 1}/4`);
    await expect(root.locator("mark.mrp-hit-current")).toHaveCount(1);
    await expect(root.locator("mark.mrp-hit-current")).toHaveAttribute("aria-current", "true");
    await expect.poll(() => page.evaluate(() => {
      const event = (window as FixtureWindow).__searchLocation.located.filter(item => item.event.source === "search").at(-1)?.event;
      return event?.source === "search" ? event.search.matchIndex : undefined;
    })).toBe(matchIndex);
    const result = await page.evaluate(() => {
      const fixture = (window as FixtureWindow).__searchLocation;
      return { state: fixture.report.getSearchState(), located: fixture.located.filter(item => item.event.source === "search").at(-1) };
    });
    expect(result.state).toMatchObject({ query: "needle", searching: false, matchIndex, matchCount: 4, current: address });
    expect(result.located, JSON.stringify(result)).toMatchObject({ event: { source: "search", address, search: result.state }, currentMarks: 1, visible: true });
    expect(result.located!.currentAddress).toMatchObject({ pageIndex: address.pageIndex, componentIndex: address.componentIndex, rowIndex: address.rowIndex, columnIndex: address.columnIndex });
    expect(await root.locator("td").count()).toBeLessThan(1200);
  }
  await input.press("Shift+Enter");
  await expect(root.locator(".mrp-search-count")).toHaveText("3/4");
  await expect.poll(() => page.evaluate(() => (window as FixtureWindow).__searchLocation.located.filter(item => item.event.source === "search").at(-1)?.event.address.columnIndex)).toBe(20);
  const cloned = await page.evaluate(() => {
    const report = (window as FixtureWindow).__searchLocation.report;
    const state = report.getSearchState();
    try { if (state.current) Object.assign(state.current, { columnIndex: 999 }); } catch { /* A frozen detached snapshot is also valid. */ }
    return report.getSearchState();
  });
  expect(cloned.current).toEqual(addresses[2]);
  const beforeZoom = await page.evaluate(() => (window as FixtureWindow).__searchLocation.located.length);
  await root.getByRole("button", { name: "150%", exact: true }).click();
  await expect(root.locator("mark.mrp-hit-current")).toHaveCount(1);
  expect(await page.evaluate(() => (window as FixtureWindow).__searchLocation.located.length)).toBe(beforeZoom);
  await testInfo.attach("search-location-current.png", { body: await page.screenshot(), contentType: "image/png" });
});

test("跨样式富文本一次计数并定位宽表远端，连续单元格和分段文字保持独立", async ({ page }) => {
  await mountLocation(page);
  const root = page.locator("#search-location-fixture");
  await root.getByRole("button", { name: "100%", exact: true }).click();
  await root.getByRole("button", { name: "内容搜索", exact: true }).click();
  const input = root.getByRole("textbox", { name: "内容搜索", exact: true });
  await input.fill("炉批a019");

  const addresses = [
    { pageIndex: 0, componentIndex: 7, rowIndex: 0, columnIndex: 20, occurrence: 0 },
    { pageIndex: 0, componentIndex: 112, rowIndex: 0, columnIndex: 22, occurrence: 0 }
  ];
  for (let index = 0; index < addresses.length; index++) {
    if (index) await input.press("Enter");
    await expect(root.locator(".mrp-search-count")).toHaveText(`${index + 1}/2`);
    const anchor = root.locator("mark.mrp-hit-current");
    const continuation = root.locator("mark.mrp-hit-continuation-current");
    await expect(anchor).toHaveText("炉批");
    await expect(anchor).toHaveAttribute("aria-current", "true");
    await expect(continuation).toHaveText("A019");
    expect(await anchor.evaluate(element => getComputedStyle(element).fontWeight)).toBe("700");
    expect(await continuation.evaluate(element => getComputedStyle(element).fontStyle)).toBe("italic");
    await expect.poll(() => page.evaluate(() => (window as FixtureWindow).__searchLocation.located.map(item => item.event.address))).toEqual(addresses.slice(0, index + 1));
    expect(await root.locator("td").count()).toBeLessThan(1200);
  }
  await input.fill("");
  await expect(root.locator("mark.mrp-hit")).toHaveCount(0);
});

test("非表格、表头定位和清空/换单据保持当前地址与事件一致且没有过期结果", async ({ page }) => {
  await mountLocation(page);
  const root = page.locator("#search-location-fixture");
  await root.getByRole("button", { name: "100%", exact: true }).click();
  await root.getByRole("button", { name: "内容搜索", exact: true }).click();
  const input = root.getByRole("textbox", { name: "内容搜索", exact: true });
  await root.locator(".mrp-body").evaluate(element => { element.scrollTop = 1800; });
  await input.fill("same-page-note");
  await expect(root.locator(".mrp-search-count")).toHaveText("1/1");
  await expect.poll(() => page.evaluate(() => (window as FixtureWindow).__searchLocation.located.at(-1)?.event.address)).toEqual({ pageIndex: 0, componentIndex: 122, occurrence: 0 });
  expect(await page.evaluate(() => (window as FixtureWindow).__searchLocation.located.at(-1)?.visible)).toBe(true);
  const settled = await root.evaluate(async element => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const current = element.querySelector<HTMLElement>("mark.mrp-hit-current")!, rect = current.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return current === top || !!top && current.contains(top);
  });
  expect(settled, "非表格命中在后续冻结表头绘制完成后仍需可见").toBe(true);
  await input.fill("text-only");
  await expect(root.locator(".mrp-search-count")).toHaveText("1/2");
  await expect(root.locator("mark.mrp-hit-current")).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => (window as FixtureWindow).__searchLocation.located.at(-1)?.event.address)).toEqual({ pageIndex: 1, componentIndex: 0, occurrence: 0 });
  await input.press("Enter");
  await expect.poll(() => page.evaluate(() => (window as FixtureWindow).__searchLocation.located.at(-1)?.event.address)).toEqual({ pageIndex: 1, componentIndex: 0, occurrence: 1 });
  await input.fill("header-only");
  await expect(root.locator(".mrp-search-count")).toHaveText("1/1");
  await expect.poll(() => page.evaluate(() => (window as FixtureWindow).__searchLocation.located.at(-1)?.event.address)).toEqual({ pageIndex: 0, componentIndex: 1, rowIndex: 0, columnIndex: 2, occurrence: 0 });
  await input.fill("");
  await expect(root.locator("mark.mrp-hit-current")).toHaveCount(0);
  const cleared = await page.evaluate(() => (window as FixtureWindow).__searchLocation.changes.at(-1));
  expect(cleared).toMatchObject({ query: "", searching: false, matchCount: 0, current: null });
  const count = await page.evaluate(() => (window as FixtureWindow).__searchLocation.located.length);
  await input.fill("needle"); await input.fill("no-match-final");
  await expect(root.locator(".mrp-search-hint")).toHaveText("没有匹配内容");
  expect(await page.evaluate(() => (window as FixtureWindow).__searchLocation.located.length)).toBe(count);
  await input.fill("needle");
  await page.evaluate(async () => { await (window as FixtureWindow).__searchLocation.report.reload(); });
  await expect(root.locator("mark.mrp-hit-current")).toHaveCount(0);
  expect(await page.evaluate(() => (window as FixtureWindow).__searchLocation.report.getSearchState())).toMatchObject({ query: "", searching: false, matchCount: 0, current: null });
  expect(await page.evaluate(() => (window as FixtureWindow).__searchLocation.located.length)).toBe(count);
  const field = await page.evaluate(async () => {
    const fixture = (window as FixtureWindow).__searchLocation;
    const located = await fixture.report.focusField({ field: "c23", rowKey: "R120" });
    const active = document.activeElement as HTMLElement | null;
    return { located, event: fixture.located.at(-1)?.event, activeColumn: active?.dataset.mrColumnIndex };
  });
  expect(field).toMatchObject({ located: true, activeColumn: "23", event: { source: "field", address: { pageIndex: 0, componentIndex: 121, rowIndex: 0, columnIndex: 23 } } });
  const invalid = await page.evaluate(async () => {
    const fixture = (window as FixtureWindow).__searchLocation, before = fixture.located.length;
    const located = await fixture.report.focusCell({ pageIndex: 999, componentIndex: 0, rowIndex: 0, columnIndex: 0 });
    return { located, events: fixture.located.length - before };
  });
  expect(invalid).toEqual({ located: false, events: 0 });
});

test("100%/150%焦点与搜索不穿透冻结列、表头和交叉角，原生横滚无需等待处理器", async ({ page }, testInfo) => {
  await mountLocation(page, true);
  const root = page.locator("#search-location-fixture");
  const results = [];
  for (const zoom of ["100%", "150%"]) {
    await root.getByRole("button", { name: zoom, exact: true }).click();
    const result = await page.evaluate(async () => {
      const { report } = (window as FixtureWindow).__searchLocation;
      const root = document.getElementById("search-location-fixture")!;
      const viewport = root.querySelector<HTMLElement>(".mrp-body")!;
      const cell = (row: number, column: number) => root.querySelector<HTMLElement>(`[data-mr-component-index="0"] td[data-mr-row-index="${row}"][data-mr-column-index="${column}"]`)!;
      const hit = (element: HTMLElement) => {
        const rect = element.getBoundingClientRect(), top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.closest<HTMLElement>("td");
        return { row: Number(top?.dataset.mrRowIndex), column: Number(top?.dataset.mrColumnIndex) };
      };
      await report.focusCell({ pageIndex: 0, componentIndex: 0, rowIndex: 4, columnIndex: 3 });
      viewport.scrollTop = 0; viewport.scrollLeft = 350;
      const frozen = cell(4, 1), ordinary = cell(4, 3);
      let first = frozen.getBoundingClientRect(), second = ordinary.getBoundingClientRect();
      viewport.scrollLeft += second.left - first.left;
      first = frozen.getBoundingClientRect(); second = ordinary.getBoundingClientRect();
      const horizontal = { top: hit(frozen), overlap: Math.min(first.right, second.right) - Math.max(first.left, second.left),
        focused: ordinary.matches(".mrp-cell-focus"), backing: getComputedStyle(frozen, "::before").backgroundColor,
        layers: [Number(getComputedStyle(ordinary).zIndex), Number(getComputedStyle(frozen).zIndex)] };
      // Let the vertical header offset settle once; horizontal frozen columns above did not wait.
      viewport.scrollLeft = 0; viewport.scrollTop = 100;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      await report.focusCell({ pageIndex: 0, componentIndex: 0, rowIndex: 4, columnIndex: 3 });
      viewport.scrollTop = 100;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const header = cell(0, 3), body = cell(4, 3);
      viewport.scrollTop += body.getBoundingClientRect().top - header.getBoundingClientRect().top;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const vertical = { top: hit(header), focused: body.matches(".mrp-cell-focus"), layers: [Number(getComputedStyle(body).zIndex), Number(getComputedStyle(header).zIndex)],
        geometry: { header: header.getBoundingClientRect().toJSON(), body: body.getBoundingClientRect().toJSON(), view: viewport.getBoundingClientRect().toJSON(), scroll: viewport.scrollTop } };
      await report.focusCell({ pageIndex: 0, componentIndex: 0, rowIndex: 4, columnIndex: 0 });
      viewport.scrollTop = 100;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const corner = cell(0, 0), column = cell(4, 0);
      viewport.scrollTop += column.getBoundingClientRect().top - corner.getBoundingClientRect().top;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const crossing = { top: hit(corner), focused: column.matches(".mrp-cell-focus"), layers: [Number(getComputedStyle(column).zIndex), Number(getComputedStyle(corner).zIndex)] };
      return { horizontal, vertical, crossing };
    });
    expect(result.horizontal.focused).toBe(true);
    expect(result.horizontal.overlap).toBeGreaterThan(50);
    expect(result.horizontal.top).toEqual({ row: 4, column: 1 });
    expect(result.horizontal.backing).toBe("rgb(255, 255, 255)");
    expect(result.horizontal.layers[0]).toBeLessThan(result.horizontal.layers[1]!);
    expect(result.vertical.focused).toBe(true);
    expect(result.vertical.top, JSON.stringify({ zoom, result })).toEqual({ row: 0, column: 3 });
    expect(result.vertical.layers[0]).toBeLessThan(result.vertical.layers[1]!);
    expect(result.crossing.focused).toBe(true);
    expect(result.crossing.top).toEqual({ row: 0, column: 0 });
    expect(result.crossing.layers[0]).toBeLessThan(result.crossing.layers[1]!);
    results.push({ zoom, ...result });
  }
  await testInfo.attach("focus-frozen-layers.json", { body: JSON.stringify(results, null, 2), contentType: "application/json" });
  await testInfo.attach("focus-frozen-layers.png", { body: await page.screenshot(), contentType: "image/png" });
});

test("小网格无需虚拟化也能把搜索目标移出冻结表头和冻结列遮挡后再通知完成", async ({ page }) => {
  await mountLocation(page, true);
  const root = page.locator("#search-location-fixture");
  await root.getByRole("button", { name: "内容搜索", exact: true }).click();
  const input = root.getByRole("textbox", { name: "内容搜索", exact: true });
  for (const zoom of ["100%", "150%"]) {
    await root.getByRole("button", { name: zoom, exact: true }).click();
    await input.fill("");
    await root.locator(".mrp-body").evaluate(element => { element.scrollLeft = 350; element.scrollTop = 180; });
    await input.fill("R4C3");
    await expect(root.locator(".mrp-search-count")).toHaveText("1/1");
    await expect.poll(() => page.evaluate(() => {
      const event = (window as FixtureWindow).__searchLocation.located.at(-1)?.event;
      return event?.source === "search" ? event.search.query : undefined;
    })).toBe("R4C3");
    expect(await page.evaluate(() => (window as FixtureWindow).__searchLocation.located.at(-1)?.visible)).toBe(true);
    await input.fill("R0C3");
    await expect(root.locator(".mrp-search-count")).toHaveText("1/1");
    await expect.poll(() => page.evaluate(() => {
      const event = (window as FixtureWindow).__searchLocation.located.at(-1)?.event;
      return event?.source === "search" ? event.search.query : undefined;
    })).toBe("R0C3");
    expect(await page.evaluate(() => (window as FixtureWindow).__searchLocation.located.at(-1)?.visible)).toBe(true);
    expect(await root.locator("td").count()).toBe(480);
  }
});
