import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

test("超大单页在浏览器完成前可取消，后续排版与同步结果一致", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://localhost:8610");
  await expect(page.getByText("产品出库单")).toBeVisible();
  const url = `/@fs${fileURLToPath(new URL("../packages/mach-report/src/layout/paginate.ts", import.meta.url))}`;
  const result = await page.evaluate(async url => {
    const { paginateTemplateAsync, paginateTemplate } = await import(url) as typeof import("../packages/mach-report/src/layout/paginate");
    const size = 4000;
    let reads = 0, readsAtCancellation = -1;
    const rows = Array.from({ length: size }, (_, index) => ({ id: `ID-${index}`, get value() { reads++; return index % 3 ? index : 0; } }));
    const template: import("../packages/mach-report/src/layout/paginate").ReportTemplate = { pages: [{ widthMm: 100, heightMm: 100_000, components: [
      { kind: "list", dataset: "detail", leftMm: 2, topMm: 8, widthMm: 90, rowHeightMm: 5,
        columns: [{ field: "id", header: "ID", widthMm: 45 }, { field: "value", header: "Value", widthMm: 45 }] }
    ] }] };
    const controller = new AbortController();
    const timer = setTimeout(() => { readsAtCancellation = reads; controller.abort("superseded"); }, 0);
    let rejectedAs = "completed";
    try { await paginateTemplateAsync(template, { detail: rows }, { signal: controller.signal }); }
    catch (error) { rejectedAs = (error as Error).name; }
    finally { clearTimeout(timer); }
    const stoppedAt = reads;
    await new Promise<void>(resolve => setTimeout(resolve, 20));
    const noLateReads = reads === stoppedAt;
    const data = { detail: rows.slice(0, 320) };
    const synchronous = paginateTemplate(template, data);
    const next = await paginateTemplateAsync(template, data);
    return { size, readsAtCancellation, stoppedAt, noLateReads, rejectedAs, pages: next.plan.pages.length, sameResult: JSON.stringify(next) === JSON.stringify(synchronous) };
  }, url);
  expect(result.rejectedAs).toBe("AbortError");
  expect(result.readsAtCancellation).toBeGreaterThanOrEqual(0);
  expect(result.readsAtCancellation).toBeLessThan(result.size);
  expect(result.stoppedAt).toBe(result.readsAtCancellation);
  expect(result.noLateReads).toBe(true);
  expect(result.pages).toBe(1);
  expect(result.sameResult).toBe(true);
  expect(errors).toEqual([]);
  await info.attach("single-page-scheduling.json", { body: JSON.stringify(result, null, 2), contentType: "application/json" });
});

for (const phase of ["measure", "place"] as const) {
  test(`单个大型流式区域在${phase}阶段可取消，随后完整排版保持一致`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("http://localhost:8610");
    await expect(page.getByText("产品出库单")).toBeVisible();
    const url = `/@fs${fileURLToPath(new URL("../packages/mach-report/src/layout/paginate.ts", import.meta.url))}`;
    const result = await page.evaluate(async ({ url, phase }) => {
      const { paginateTemplateAsync, paginateTemplate } = await import(url) as typeof import("../packages/mach-report/src/layout/paginate");
      const size = 4000, controller = new AbortController();
      let processed = 0, processedAtCancellation = -1, timer: ReturnType<typeof setTimeout> | undefined;
      const observe = () => {
        if (++processed === 1) timer = setTimeout(() => { processedAtCancellation = processed; controller.abort("superseded"); }, 0);
      };
      const components: import("../packages/mach-report/src/schema/render-plan").PlanComponent[] = Array.from({ length: size }, (_, index) => {
        let heightReads = 0, bindingRead = false;
        return { kind: "rect", nid: `static-${index}`, leftMm: 1, topMm: 5 + index * 2, widthMm: 1,
          // Flow validation reads height once before measuring the complete band.
          get heightMm() { if (++heightReads === 2 && phase === "measure") observe(); return 1; },
          // The initial template binding guard reads this before placement clones the component.
          get chartBinding() { if (bindingRead && phase === "place") observe(); bindingRead = true; return undefined; },
        };
      });
      const template: import("../packages/mach-report/src/layout/paginate").ReportTemplate = { pages: [{ widthMm: 100, heightMm: 100_000, components,
        flow: { bands: [{ componentIds: components.map(component => component.nid!), topMm: 5, heightMm: size * 2 }] },
      }] };
      let rejectedAs = "completed";
      try { await paginateTemplateAsync(template, {}, { signal: controller.signal }); }
      catch (error) { rejectedAs = (error as Error).name; }
      finally { clearTimeout(timer); }
      const stoppedAt = processed;
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      const noLateReads = processed === stoppedAt;
      const synchronous = paginateTemplate(template, {});
      const next = await paginateTemplateAsync(template, {});
      return { phase, size, processedAtCancellation, stoppedAt, noLateReads, rejectedAs, pages: next.plan.pages.length,
        components: next.plan.pages[0]?.components.length, sameResult: JSON.stringify(next) === JSON.stringify(synchronous) };
    }, { url, phase });
    expect(result.rejectedAs).toBe("AbortError");
    expect(result.processedAtCancellation).toBeGreaterThan(0);
    expect(result.processedAtCancellation).toBeLessThan(result.size);
    expect(result.stoppedAt).toBe(result.processedAtCancellation);
    expect(result.noLateReads).toBe(true);
    expect(result.pages).toBe(1);
    expect(result.components).toBe(result.size);
    expect(result.sameResult).toBe(true);
    expect(errors).toEqual([]);
    await info.attach(`single-flow-band-${phase}-scheduling.json`, { body: JSON.stringify(result, null, 2), contentType: "application/json" });
  });
}

for (const mode of ["master", "detail"] as const) {
  test(`数据视觉的${mode}域准备可取消，后续零值与完整排版保持一致`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("http://localhost:8610");
    await expect(page.getByText("产品出库单")).toBeVisible();
    const url = `/@fs${fileURLToPath(new URL("../packages/mach-report/src/layout/paginate.ts", import.meta.url))}`;
    const result = await page.evaluate(async ({ url, mode }) => {
      const { paginateTemplateAsync, paginateTemplate } = await import(url) as typeof import("../packages/mach-report/src/layout/paginate");
      const size = 20_000, controller = new AbortController();
      let reads = 0, readsAtCancellation = -1, timer: ReturnType<typeof setTimeout> | undefined;
      const rows = Array.from({ length: size }, (_, index) => ({ parent: "one", get metric() {
        if (++reads === 1) timer = setTimeout(() => { readsAtCancellation = reads; controller.abort("superseded"); }, 0);
        return index;
      } }));
      const columns: import("../packages/mach-report/src/layout/paginate").ListColumn[] = [{ field: "metric", header: "Metric", widthMm: 80, visual: { kind: "dataBar" } }];
      const component: import("../packages/mach-report/src/layout/paginate").ListComponent = mode === "master"
        ? { kind: "list", dataset: "detail", leftMm: 0, topMm: 0, widthMm: 90, rowHeightMm: 2, columns }
        : { kind: "list", dataset: "master", leftMm: 0, topMm: 0, widthMm: 90, rowHeightMm: 2, columns: [{ field: "id", header: "ID", widthMm: 80 }],
          detail: { dataset: "detail", parentKey: "id", foreignKey: "parent", columns } };
      const template: import("../packages/mach-report/src/layout/paginate").ReportTemplate = { pages: [{ widthMm: 100, heightMm: 100_000, components: [component] }] };
      let rejectedAs = "completed";
      try { await paginateTemplateAsync(template, { master: [{ id: "one" }], detail: rows }, { signal: controller.signal }); }
      catch (error) { rejectedAs = (error as Error).name; }
      finally { clearTimeout(timer); }
      const stoppedAt = reads;
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      const noLateReads = reads === stoppedAt;
      const data = { master: [{ id: "one" }], detail: Array.from({ length: 320 }, (_, index) => ({ parent: "one", metric: index % 9 ? index : 0 })) };
      const synchronous = paginateTemplate(template, data), next = await paginateTemplateAsync(template, data);
      const cells = next.plan.pages.flatMap(page => page.components).filter(component => component.table?.role === "body")
        .map(component => component.grid?.cells[0]?.[0]).filter(cell => typeof cell?.value === "number");
      return { mode, size, readsAtCancellation, stoppedAt, noLateReads, rejectedAs,
        sameResult: JSON.stringify(next) === JSON.stringify(synchronous), values: cells.length,
        firstZero: cells[0]?.value === 0 && cells[0]?.dataBar?.start === 0 && cells[0]?.dataBar?.end === 0,
        lastEnd: cells[cells.length - 1]?.dataBar?.end };
    }, { url, mode });
    expect(result.rejectedAs).toBe("AbortError");
    expect(result.readsAtCancellation).toBeGreaterThan(0); expect(result.readsAtCancellation).toBeLessThan(result.size);
    expect(result.stoppedAt).toBe(result.readsAtCancellation); expect(result.noLateReads).toBe(true);
    expect(result.sameResult).toBe(true); expect(result.values).toBe(320); expect(result.firstZero).toBe(true); expect(result.lastEnd).toBe(1);
    expect(errors).toEqual([]);
    await info.attach(`visual-domain-${mode}-scheduling.json`, { body: JSON.stringify(result, null, 2), contentType: "application/json" });
  });
}
