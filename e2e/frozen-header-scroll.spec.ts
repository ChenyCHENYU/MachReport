import { expect, test, type Page } from "@playwright/test";
import type { MachReportHandle } from "../packages/mach-report/src/vue/controller";

type FixtureWindow = Window & { __verticalFreeze: { report: MachReportHandle; original: string } };

async function mountReport(page: Page, context = false, frozenColumns = 2): Promise<void> {
  await page.goto("http://localhost:8610");
  await expect(page.getByText("产品出库单")).toBeVisible();
  await page.evaluate(async ({ context, frozenColumns }) => {
    const source = await fetch("/src/main.ts").then(response => response.text());
    const vueUrl = source.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    const reportUrl = source.match(/from ["']([^"']*mach-report\/src\/vue\/index\.ts[^"']*)["']/)?.[1];
    if (!vueUrl || !reportUrl) throw new Error("Missing preview module URLs");
    const { createApp, h } = await import(vueUrl) as typeof import("vue");
    const { ReportPreview, createTableTemplate, createReportSource, useMachReport } = await import(reportUrl) as typeof import("../packages/mach-report/src/vue/index");
    const columns = Array.from({ length: 32 }, (_, index) => ({
      field: `c${index}`,
      header: context && index === 0 ? "精炼进站\n送电开始\n送电结束" : `字段 ${index + 1}`,
      widthMm: 29
    }));
    const detail = Array.from({ length: 132 }, (_, row) => Object.fromEntries(columns.map((column, index) => [column.field, `R${row + 1}C${index + 1}`])));
    const template = createTableTemplate({ layout: "wide", title: "纵向冻结验收", titleStyle: { align: "left" }, columns, listOptions: { rowHeightMm: 7, rowKey: "c0" } });
    if (context) {
      const components = template.pages[0]!.components;
      components[1]!.topMm = 30;
      components.splice(1, 0, {
        kind: "text", leftMm: 10, topMm: 21, widthMm: 160, heightMm: 5,
        text: "厂别 YTS0    日期 2026-11-25 至 2026-11-30    实时查询    口径 20261126.1",
        style: { fontSize: 8, align: "left" }
      });
    }
    const fetcher = createReportSource({ fixture: { template, datasets: { detail } } });
    const target = document.createElement("div");
    target.id = "vertical-freeze-fixture";
    target.style.cssText = "position:fixed;inset:0;z-index:9999;background:white";
    document.body.append(target);
    const report = useMachReport();
    (window as FixtureWindow).__verticalFreeze = { report, original: "" };
    createApp({ render: () => h(ReportPreview, {
      ref: report.ref, reportId: "fixture", fetcher, height: "100vh",
      interaction: { freezeHeaders: true, frozenColumns, freezeHeaderContext: context },
      showExport: false, showPrint: false, showPdfWindow: false
    }) }).mount(target);
  }, { context, frozenColumns });
  const root = page.locator("#vertical-freeze-fixture");
  await expect(root.locator('[data-page="2"] [role="columnheader"]').first()).toBeVisible();
  await page.evaluate(() => {
    const fixture = (window as FixtureWindow).__verticalFreeze;
    fixture.original = JSON.stringify(fixture.report.getPlan());
  });
}

test("生成宽表的真实表头在纵横滚动同一帧内稳定，分页边界不串页", async ({ page }, testInfo) => {
  await mountReport(page);
  const root = page.locator("#vertical-freeze-fixture");
  const viewport = root.locator(".mrp-body");
  for (const zoom of ["100%", "150%"]) {
    await root.getByRole("button", { name: zoom, exact: true }).click();
    const result = await viewport.evaluate(async element => {
      const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      element.scrollLeft = 0;
      element.scrollTop = 0;
      await nextFrame();
      const first = element.querySelector<HTMLElement>('[data-page="1"]')!;
      const second = element.querySelector<HTMLElement>('[data-page="2"]')!;
      const corner = (holder: Element) => holder.querySelector<HTMLElement>('[role="columnheader"][data-mr-column-index="0"]')!;
      const topEdge = element.getBoundingClientRect().top + element.clientTop;
      const leftEdge = element.getBoundingClientRect().left + element.clientLeft;
      const firstCorner = corner(first), secondCorner = corner(second);
      const firstHeight = firstCorner.getBoundingClientRect().height;
      const firstOffset = firstCorner.getBoundingClientRect().top - topEdge;
      const firstEnd = first.getBoundingClientRect().bottom - topEdge;
      const secondOffset = secondCorner.getBoundingClientRect().top - topEdge;
      let events = 0;
      const count = () => { events++; };
      element.addEventListener("scroll", count);
      const hit = (cell: HTMLElement, offsetY?: number) => {
        const rect = cell.getBoundingClientRect();
        const target = document.elementFromPoint(rect.left + rect.width / 2, offsetY ?? rect.top + rect.height / 2);
        return target === cell || !!target && cell.contains(target);
      };
      const sample = (holder: Element) => {
        const cell = corner(holder), rect = cell.getBoundingClientRect();
        const ordinary = Array.from(holder.querySelectorAll<HTMLElement>('[role="columnheader"]')).find(candidate => {
          const box = candidate.getBoundingClientRect();
          return Number(candidate.dataset.mrColumnIndex) >= 2 && box.left >= leftEdge + rect.width * 2 && box.right <= leftEdge + element.clientWidth;
        });
        const band = cell.closest<HTMLElement>(".mrp-header-sticky");
        return { top: rect.top - topEdge, left: rect.left - leftEdge, hit: hit(cell), ordinaryHit: !!ordinary && hit(ordinary),
          position: band && getComputedStyle(band).position,
          background: getComputedStyle(cell, "::before").backgroundColor,
          bandBackground: band && getComputedStyle(band, "::before").backgroundColor };
      };
      // These scroll assignments and layout reads share a single browser task. A scroll
      // listener cannot make the header catch up before any of these assertions.
      const immediate = [32, 180, 370, 80, 280].map((offset, index) => {
        element.scrollLeft = [290, 510, 690, 340, 460][index]!;
        element.scrollTop = firstOffset + offset;
        return sample(first);
      });
      const immediateEvents = events;
      await nextFrame();
      const afterFrames = sample(first);
      element.scrollTop = firstEnd - firstHeight / 2;
      const boundary = {
        firstBottom: firstCorner.getBoundingClientRect().bottom - first.getBoundingClientRect().bottom,
        firstHit: hit(firstCorner, topEdge + firstHeight / 4),
        distinct: firstCorner.getBoundingClientRect().bottom <= secondCorner.getBoundingClientRect().top + 1
      };
      element.scrollTop = secondOffset + 150;
      const nextPage = sample(second);
      await nextFrame();
      const nextPageSettled = sample(second);
      const settledEvents = events;
      element.removeEventListener("scroll", count);
      return { immediate, afterFrames, boundary, nextPage, nextPageSettled, immediateEvents, settledEvents };
    });
    await testInfo.attach(`frozen-header-${zoom}.json`, { body: JSON.stringify(result, null, 2), contentType: "application/json" });
    expect(result.immediateEvents).toBe(0);
    expect(result.settledEvents).toBeGreaterThan(0);
    for (const sample of [...result.immediate, result.afterFrames, result.nextPage, result.nextPageSettled]) {
      expect(Math.abs(sample.top), JSON.stringify({ zoom, result })).toBeLessThan(2);
      expect(Math.abs(sample.left)).toBeLessThan(2);
      expect(sample.hit).toBe(true);
      expect(sample.ordinaryHit).toBe(true);
      expect(sample.position).toBe("sticky");
      expect(sample.background).toBe("rgb(255, 255, 255)");
      expect(sample.bandBackground).toBe("rgb(255, 255, 255)");
    }
    expect(Math.abs(result.boundary.firstBottom)).toBeLessThan(2);
    expect(result.boundary.firstHit).toBe(true);
    expect(result.boundary.distinct).toBe(true);
  }
  expect(await page.evaluate(() => {
    const fixture = (window as FixtureWindow).__verticalFreeze;
    return JSON.stringify(fixture.report.getPlan()) === fixture.original;
  })).toBe(true);
});

test("多行列头保留标题和日期口径，继续滚动时由续页接替", async ({ page }, testInfo) => {
  await mountReport(page, true, 0);
  const root = page.locator("#vertical-freeze-fixture");
  const viewport = root.locator(".mrp-body");
  const title = viewport.locator('[data-page="1"] .mr-kind-text', { hasText: "纵向冻结验收" });
  const metadata = viewport.locator('[data-page="1"] .mr-kind-text', { hasText: "口径 20261126.1" });
  await expect(title).toBeVisible();
  await expect(metadata).toBeVisible();
  await expect(viewport.locator('[data-page="2"] .mr-kind-text')).toHaveCount(0);
  const firstBandHeight = await page.evaluate(() => {
    const components = (window as FixtureWindow).__verticalFreeze.report.getPlan()!.pages[0]!.components;
    const header = components.find(item => item.table?.role === "header")!;
    return header.topMm + header.heightMm - components[0]!.topMm;
  });
  expect(firstBandHeight).toBeGreaterThan(32);
  for (const zoom of ["100%", "150%"]) {
    await root.getByRole("button", { name: zoom, exact: true }).click();
    const result = await viewport.evaluate(async element => {
      const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      element.scrollTop = 0;
      await nextFrame();
      const first = element.querySelector<HTMLElement>('[data-page="1"]')!;
      const second = element.querySelector<HTMLElement>('[data-page="2"]')!;
      const texts = Array.from(first.querySelectorAll<HTMLElement>(".mr-kind-text")).slice(0, 2);
      const column = (holder: HTMLElement) => holder.querySelector<HTMLElement>('[role="columnheader"][data-mr-column-index="0"]')!;
      const topEdge = element.getBoundingClientRect().top + element.clientTop;
      const targets = [...texts, column(first)];
      const sample = (target: HTMLElement) => {
        const rect = target.getBoundingClientRect();
        const top = document.elementFromPoint(rect.left + Math.min(14, rect.width / 2), rect.top + rect.height / 2);
        return { top: rect.top - topEdge, left: rect.left, height: rect.height, hit: top === target || !!top && target.contains(top) };
      };
      const atRest = targets.map(sample);
      const start = atRest[0]!.top;
      const secondOffset = sample(column(second)).top;
      const immediate = [75, 330, 150].map(offset => {
        element.scrollTop = start + offset;
        return targets.map(sample);
      });
      await nextFrame();
      const afterFrames = targets.map(sample);
      element.scrollTop = secondOffset + 120;
      const nextPage = {
        oldBottom: column(first).getBoundingClientRect().bottom - topEdge,
        next: sample(column(second)),
        texts: second.querySelectorAll(".mr-kind-text").length
      };
      return { atRest, immediate, afterFrames, nextPage };
    });
    await testInfo.attach(`frozen-header-context-${zoom}.json`, { body: JSON.stringify(result, null, 2), contentType: "application/json" });
    expect(result.atRest).toHaveLength(3);
    expect(result.atRest.every(item => item.hit)).toBe(true);
    for (const samples of [...result.immediate, result.afterFrames]) {
      for (const [index, sample] of samples.entries()) {
        const original = result.atRest[index]!;
        expect(Math.abs(sample.top - (original.top - result.atRest[0]!.top)), JSON.stringify({ zoom, result })).toBeLessThan(2);
        expect(sample.left).toBeCloseTo(original.left, 1);
        expect(sample.height).toBeCloseTo(original.height, 1);
        expect(sample.hit).toBe(true);
      }
    }
    expect(result.nextPage.oldBottom).toBeLessThan(0);
    expect(Math.abs(result.nextPage.next.top)).toBeLessThan(2);
    expect(result.nextPage.next.hit).toBe(true);
    expect(result.nextPage.texts).toBe(0);
  }
  await viewport.evaluate(element => { element.scrollTop = 240; });
  await expect(viewport.locator('[data-page="1"] [role="columnheader"]').first()).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("frozen-header-context.png") });
  await testInfo.attach("frozen-header-context", { path: testInfo.outputPath("frozen-header-context.png"), contentType: "image/png" });
  // The same opt-in should leave readable space for rows when embedded in a short panel.
  await page.setViewportSize({ width: 1440, height: 226 });
  await expect(viewport.locator(".mrp-header-with-context")).toHaveCount(0);
  const shortPanel = await viewport.evaluate(element => {
    element.scrollTop = 290;
    const holder = element.querySelector<HTMLElement>('[data-page="1"]')!;
    const header = holder.querySelector<HTMLElement>('[role="columnheader"]')!;
    const bounds = element.getBoundingClientRect(), headerBounds = header.getBoundingClientRect();
    const beneath = document.elementFromPoint(headerBounds.left + 5, headerBounds.bottom + 12);
    return {
      headerOffset: headerBounds.top - bounds.top - element.clientTop,
      visibleBody: !!beneath?.closest('[role="gridcell"]')
    };
  });
  expect(Math.abs(shortPanel.headerOffset)).toBeLessThan(2);
  expect(shortPanel.visibleBody).toBe(true);
});
