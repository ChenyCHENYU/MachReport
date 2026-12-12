import { afterEach, expect, it, vi } from "vitest";
import { effectScope, shallowRef } from "vue";
import { createPageViewportRenderer, renderPage, type RenderPlan } from "@agile-team/mach-report";
import { useFrozenPanes } from "../composables/useFrozenPanes";
import { patchPreviewGridText } from "../../render/preview-grid-delta";

const box = (left: number, top: number) => ({ left, top, right: left + 500, bottom: top + 500, x: left, y: top, width: 500, height: 500, toJSON: () => ({}) });
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });
function fixture() {
  const plan: RenderPlan = { schemaVersion: "test", pages: [{ pageWidthMm: 300, pageHeightMm: 300, components: [
    { kind: "rect", leftMm: 10, topMm: 5, widthMm: 280, heightMm: 8, table: { id: "a", role: "header", rowIndex: -1, columnKeys: ["id", "qty"] }, style: { backgroundColor: "#e8eff8" }, grid: { colWidthsMm: [30, 250], cells: [[{ text: "编号" }, { text: "数量" }]] } },
    ...Array.from({ length: 50 }, (_, index) => ({ kind: "rect" as const, leftMm: 10, topMm: 13 + index * 5, widthMm: 280, heightMm: 5, table: { id: "a", role: "body" as const, rowIndex: index, columnKeys: ["id", "qty"] }, grid: { colWidthsMm: [30, 250], cells: [[{ text: `00${index}` }, { value: 0 }]] } }))
  ] }] };
  const original = JSON.stringify(plan), scope = effectScope();
  const root = document.createElement("div"), holder = document.createElement("div");
  holder.className = "mrp-page-holder"; holder.dataset.page = "1"; holder.append(renderPage(plan.pages[0]!, 96, {}, document)); root.append(holder); document.body.append(root);
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(box(0, 0));
  const pageBox = vi.spyOn(holder, "getBoundingClientRect").mockReturnValue(box(-200, -70));
  let viewportHeight = 500, viewportWidth = 0;
  Object.defineProperty(root, "clientHeight", { get: () => viewportHeight });
  Object.defineProperty(root, "clientWidth", { get: () => viewportWidth });
  const options = { frozenColumns: 1, freezeHeaders: true, freezeHeaderContext: false };
  const planRef = shallowRef<RenderPlan | null>(plan);
  const zoom = shallowRef(1);
  const frozen = scope.run(() => useFrozenPanes({ root: shallowRef(root), viewport: shallowRef(root), plan: planRef, zoom, options: () => options }))!;
  return { root, holder, pageBox, options, planRef, zoom, frozen, original, scope,
    resize: (height: number, width = viewportWidth) => { viewportHeight = height; viewportWidth = width; } };
}
it("keeps original cells and freezes a generated header without per-scroll DOM reads or writes", () => {
  const f = fixture(); f.frozen.refresh();
  expect(f.root.querySelectorAll(".mrp-cell-frozen")).toHaveLength(51);
  const first = f.root.querySelector<HTMLElement>('.mrp-cell-frozen[data-mr-column-index="0"]')!;
  const rail = f.root.querySelector(".mrp-header-rail")!;
  const header = rail.querySelector<HTMLElement>('[data-mr-component-index="0"]')!;
  expect(header.style.transform).toBe("");
  expect(first.style.getPropertyValue("--mrp-frozen-fill")).toBe("#e8eff8");
  const observer = new MutationObserver(() => {}); observer.observe(f.root, { subtree: true, attributes: true, childList: true });
  const reads = Array.from(f.root.querySelectorAll<HTMLElement>("[data-mr-component-index]"), node => vi.spyOn(node, "getBoundingClientRect"));
  f.pageBox.mockClear(); f.pageBox.mockReturnValue(box(-400, -160)); f.root.dispatchEvent(new Event("scroll"));
  f.resize(470); f.frozen.refresh();
  expect(reads.every(read => read.mock.calls.length === 0)).toBe(true);
  expect(f.pageBox).not.toHaveBeenCalled();
  expect(observer.takeRecords()).toEqual([]);
  expect(f.root.querySelector(".mrp-header-rail")).toBe(rail);
  expect(first.style.position).toBe("sticky");
  expect(first.style.left).toBe("0px");
  expect(first.style.transform).not.toContain("freeze-page-x");
  expect(f.holder.firstElementChild?.getAttribute("style")).toContain("overflow: clip");
  expect(f.root.querySelector(".mrp-cell-frozen")).toBe(first);
  expect(JSON.stringify(f.planRef.value)).toBe(f.original);
  observer.disconnect(); f.scope.stop();
});

it("pins compact context above a wrapped wide-table header and preserves rows in a short viewport", () => {
  const f = fixture();
  const page = f.planRef.value!.pages[0]!;
  const original = page.components[0]!;
  const title = { kind: "text" as const, leftMm: 10, topMm: 8, widthMm: 160, heightMm: 8, text: "电炉日报" };
  const context = { ...title, topMm: 18, heightMm: 5, text: "厂别 YTS0" };
  // The three-line header increases the full band beyond 32 mm; the leading text remains compact.
  const header = { ...original, topMm: 26, heightMm: 15.45875 };
  const bodyOffset = header.topMm + header.heightMm - original.topMm - original.heightMm;
  const wide = { ...page, layout: "wide" as const, components: [title, context, header, ...page.components.slice(1).map(item => ({ ...item, topMm: item.topMm + bodyOffset }))] };
  f.planRef.value = { ...f.planRef.value!, pages: [wide] };
  const content = renderPage(wide, 96, {}, document);
  f.holder.replaceChildren(content); f.root.style.paddingTop = "24px";
  const natural = Array.from(content.children);
  const originalStyles = natural.slice(0, 3).map(node => node.getAttribute("style"));
  f.options.freezeHeaderContext = true; f.frozen.refresh();
  const band = content.querySelector<HTMLElement>(".mrp-header-with-context")!;
  expect(Array.from(band.children)).toEqual(natural.slice(0, 3));
  expect(band.style.top).toBe("-24px");
  expect(band.querySelectorAll(".mrp-frozen-header-content")).toHaveLength(2);
  f.resize(165); f.zoom.value = 1.5; f.frozen.refresh();
  const headerOnly = content.querySelector<HTMLElement>(".mrp-header-sticky")!;
  expect(headerOnly.style.top).toBe("-16px");
  expect(Array.from(headerOnly.children)).toEqual(natural.slice(2, 3));
  expect(content.querySelector(".mrp-header-with-context")).toBeNull();
  f.resize(120); f.frozen.refresh();
  expect(content.querySelector(".mrp-header-sticky")).toBeNull();
  expect(Array.from(content.children)).toEqual(natural);
  expect(content.querySelector(".mrp-cell-column-frozen")).not.toBeNull();
  f.options.freezeHeaders = false; f.options.frozenColumns = 0; f.frozen.refresh();
  expect(Array.from(content.children)).toEqual(natural);
  expect(natural.slice(0, 3).map(node => node.getAttribute("style"))).toEqual(originalStyles);
  f.scope.stop();
});
it("restores all decorations on disable/disposal and refreshes newly painted pages", () => {
  const f = fixture(); f.frozen.refresh();
  const page = renderPage(f.planRef.value!.pages[0]!, 96, {}, document); f.holder.replaceChildren(page); f.frozen.refresh();
  expect(page.querySelectorAll(".mrp-cell-frozen")).toHaveLength(51);
  f.options.frozenColumns = 0; f.options.freezeHeaders = false; f.frozen.refresh();
  expect(f.root.querySelectorAll(".mrp-cell-frozen")).toHaveLength(0);
  expect(Array.from(page.querySelectorAll<HTMLElement>("td"), node => node.style.transform).every(value => value === "")).toBe(true);
  f.options.frozenColumns = 2; f.frozen.refresh(); expect(page.querySelectorAll(".mrp-cell-frozen")).toHaveLength(102);
  f.scope.stop(); expect(page.querySelectorAll(".mrp-cell-frozen")).toHaveLength(0);
});
it("retains untouched frozen tracks when a new plan reuses the page and replaces another page", () => {
  const f = fixture();
  const before = f.planRef.value!, first = before.pages[0]!, second = { ...first };
  const holder = document.createElement("div");
  holder.className = "mrp-page-holder"; holder.dataset.page = "2";
  holder.append(renderPage(second, 96, {}, document)); f.root.append(holder);
  f.planRef.value = { ...before, pages: [first, second] }; f.frozen.refresh();
  const rail = f.holder.querySelector(".mrp-header-sticky")!;
  const cell = f.holder.querySelector(".mrp-cell-column-frozen")!;
  const oldRail = holder.querySelector(".mrp-header-sticky")!;
  const observer = new MutationObserver(() => {}); observer.observe(f.holder, { attributes: true, childList: true, subtree: true });
  const changed = { ...second, components: second.components.map((component, index) => index ? component : {
    ...component, grid: { ...component.grid!, cells: [[{ text: "新表头" }, { text: "数量" }]] }
  }) };
  holder.replaceChildren(renderPage(changed, 96, {}, document));
  f.planRef.value = { ...before, pages: [first, changed] };
  f.frozen.mounted(holder);
  expect(f.holder.querySelector(".mrp-header-sticky")).toBe(rail);
  expect(f.holder.querySelector(".mrp-cell-column-frozen")).toBe(cell);
  expect(observer.takeRecords()).toEqual([]);
  expect(oldRail.isConnected).toBe(false);
  expect(holder.querySelector(".mrp-header-sticky")?.textContent).toContain("新表头");
  observer.disconnect(); f.scope.stop();
});
it("keeps a later page's frozen header while an earlier page announces the same text publication", () => {
  const f = fixture();
  const before = f.planRef.value!, first = before.pages[0]!, second = { ...first };
  const holder = document.createElement("div"), content = renderPage(second, 96, {}, document);
  holder.className = "mrp-page-holder"; holder.dataset.page = "2";
  holder.append(content); f.root.append(holder);
  f.planRef.value = { ...before, pages: [first, second] }; f.frozen.refresh();
  const rail = holder.querySelector(".mrp-header-sticky")!;
  const identity = holder.querySelector(".mrp-cell-column-frozen")!;
  const changed = { ...second, components: second.components.map((component, index) => index !== 1 ? component : {
    ...component, grid: { ...component.grid!, cells: [[{ ...component.grid!.cells[0]![0], text: "updated" }, component.grid!.cells[0]![1]!]] }
  }) };
  f.planRef.value = { ...before, pages: [{ ...first }, changed] };
  f.frozen.mounted(f.holder);
  expect(holder.querySelector(".mrp-header-sticky")).toBe(rail);
  expect(content.textContent).not.toContain("updated");
  expect(patchPreviewGridText(content, second, changed)).toBe(true);
  f.frozen.mounted(holder);
  expect(holder.querySelector(".mrp-header-sticky")).toBe(rail);
  expect(holder.querySelector(".mrp-cell-column-frozen")).toBe(identity);
  expect(content.textContent).toContain("updated");
  f.scope.stop();
});
it("clears stale decoration when the plan disappears and cancels queued work on scope disposal", () => {
  const f = fixture(); const cancel = vi.spyOn(globalThis, "cancelAnimationFrame"); f.frozen.refresh();
  f.planRef.value = null; f.frozen.refresh(); expect(f.root.querySelectorAll(".mrp-cell-frozen")).toHaveLength(0);
  f.frozen.schedule(); f.frozen.schedule(); f.scope.stop(); expect(cancel).toHaveBeenCalledTimes(1);
});
it("decorates newly windowed frozen cells synchronously without another per-page layout read", () => {
  const f = fixture();
  const input: RenderPlan = { schemaVersion: "windowed-freeze", pages: [{ layout: "wide", pageWidthMm: 600, pageHeightMm: 600, components: [{
    kind: "rect", leftMm: 0, topMm: 0, widthMm: 600, heightMm: 600,
    grid: { colWidthsMm: Array(60).fill(10), rowHeightsMm: Array(60).fill(10), cells: Array.from({ length: 60 }, (_, row) => Array.from({ length: 60 }, (_, column) => ({ text: `${row}:${column}` }))) }
  }] }] };
  const view = createPageViewportRenderer(input.pages[0]!, 96, {}, document);
  view.update({ leftMm: 0, topMm: 0, widthMm: 60, heightMm: 60 }, undefined, f.options);
  f.planRef.value = input; f.holder.replaceChildren(view.element); f.frozen.refresh();
  view.update({ leftMm: 500, topMm: 500, widthMm: 60, heightMm: 60 }, undefined, f.options);
  f.pageBox.mockClear(); f.frozen.mounted(f.holder);
  const cell = f.root.querySelector<HTMLElement>('td[data-mr-row-index="50"][data-mr-column-index="0"]');
  expect(cell?.style.position).toBe("sticky"); expect(cell?.classList.contains("mrp-cell-frozen")).toBe(true);
  expect(f.pageBox).not.toHaveBeenCalled(); expect(f.root.querySelectorAll("td").length).toBeLessThan(250);
  f.scope.stop(); expect(f.root.querySelectorAll(".mrp-cell-frozen")).toHaveLength(0);
});

it("leaves nested grid cells in their own coordinates when a frozen window reveals them", () => {
  const f = fixture();
  const input: RenderPlan = { schemaVersion: "nested", pages: [{ layout: "wide", pageWidthMm: 300, pageHeightMm: 60, components: [{
    kind: "rect", leftMm: 0, topMm: 0, widthMm: 300, heightMm: 60,
    grid: { colWidthsMm: [30, 120, 150], rowHeightsMm: [10, 50], cells: [
      [{ text: "编号" }, { text: "类型" }, { text: "明细" }],
      [{ text: "01" }, { text: "材料" }, { children: [{
        kind: "rect", leftMm: 5, topMm: 5, widthMm: 120, heightMm: 20,
        grid: { cells: [[{ text: "A" }, { text: "B" }], [{ text: "1" }, { text: "2" }]] }
      }] }]
    ] }
  }] }] };
  const view = createPageViewportRenderer(input.pages[0]!, 96, {}, document);
  const area = { leftMm: 0, topMm: 0, widthMm: 60, heightMm: 60 };
  view.update(area, undefined, f.options);
  f.planRef.value = input; f.holder.replaceChildren(view.element); f.frozen.refresh();
  expect(view.element.querySelector("td table")).toBeNull();
  view.update({ ...area, leftMm: 200 }, undefined, f.options);
  const nested = view.element.querySelector<HTMLTableElement>("td table")!;
  const original = nested.outerHTML;
  f.frozen.mounted(f.holder);
  expect(view.element.querySelectorAll(".mrp-cell-frozen")).toHaveLength(3);
  expect(nested.outerHTML).toBe(original);
  f.scope.stop();
});

it("keeps focused cells in their own pane and removes focus-layer overrides when freezing is disabled", () => {
  const f = fixture();
  const corner = f.root.querySelector<HTMLElement>('[data-mr-component-index="0"] td[data-mr-column-index="0"]')!;
  const body = f.root.querySelector<HTMLElement>('[data-mr-component-index="1"] td[data-mr-column-index="0"]')!;
  const plain = f.root.querySelector<HTMLElement>('[data-mr-component-index="1"] td[data-mr-column-index="1"]')!;
  const before = [corner, body, plain].map(cell => cell.style.cssText);
  // Freezing must preserve the focused real cell rather than replace it with a cloned overlay.
  body.classList.add("mrp-cell-focus");
  f.frozen.refresh();
  expect(corner.style.zIndex).toBe("var(--mrp-layer-corner)");
  expect(corner.style.getPropertyValue("--mrp-cell-focus-layer")).toBe("var(--mrp-layer-corner-focus)");
  expect(body.style.zIndex).toBe("var(--mrp-layer-column)");
  expect(body.style.getPropertyValue("--mrp-cell-focus-layer")).toBe("var(--mrp-layer-column-focus)");
  expect(plain.style.getPropertyValue("--mrp-cell-focus-layer")).toBe("");
  f.options.frozenColumns = 0; f.options.freezeHeaders = false; f.frozen.refresh();
  expect([corner, body, plain].map(cell => cell.style.cssText)).toEqual(before);
  expect(body.classList.contains("mrp-cell-focus")).toBe(true);
  expect(JSON.stringify(f.planRef.value)).toBe(f.original);
  f.scope.stop();
});

it("separates a standalone grid's header, identity column and corner focus layers", () => {
  const f = fixture();
  const input: RenderPlan = { schemaVersion: "grid-layers", pages: [{ pageWidthMm: 100, pageHeightMm: 100, components: [{
    kind: "rect", leftMm: 0, topMm: 0, widthMm: 100, heightMm: 30,
    grid: { colWidthsMm: [30, 70], cells: [[{ text: "编号" }, { text: "名称" }], [{ text: "001" }, { text: "真实内容" }]] }
  }] }] };
  f.planRef.value = input; f.holder.replaceChildren(renderPage(input.pages[0]!, 96, {}, document)); f.frozen.refresh();
  const layers = Array.from(f.holder.querySelectorAll<HTMLElement>("td"), cell => [cell.style.zIndex, cell.style.getPropertyValue("--mrp-cell-focus-layer")]);
  expect(layers).toEqual([
    ["var(--mrp-layer-corner)", "var(--mrp-layer-corner-focus)"],
    ["var(--mrp-layer-header)", "var(--mrp-layer-header-focus)"],
    ["var(--mrp-layer-column)", "var(--mrp-layer-column-focus)"],
    ["", ""]
  ]);
  f.scope.stop();
  expect(f.holder.querySelectorAll(".mrp-cell-frozen")).toHaveLength(0);
  expect(Array.from(f.holder.querySelectorAll<HTMLElement>("td"), cell => cell.style.getPropertyValue("--mrp-cell-focus-layer"))).toEqual(["", "", "", ""]);
});

it.each([1, 1.5])("uses native sticky only on the first row at zoom %s", zoom => {
  const f = fixture();
  const input: RenderPlan = { schemaVersion: "header-band", pages: [{ pageWidthMm: 120, pageHeightMm: 240, components: [{
    kind: "rect", leftMm: 10, topMm: 10, widthMm: 100, heightMm: 200,
    grid: { colWidthsMm: [50, 50], rowHeightsMm: Array(20).fill(10), cells: Array.from({ length: 20 }, (_, row) => [{ text: String(row) }, { text: "value" }]) }
  }] }] };
  f.planRef.value = input; f.zoom.value = zoom; f.holder.replaceChildren(renderPage(input.pages[0]!, 96, {}, document));
  const component = f.holder.querySelector<HTMLElement>("[data-mr-component-index]")!;
  f.root.style.paddingTop = "24px";
  f.frozen.refresh();
  expect(component.style.transform).toBe(""); // Only the header cells move.
  const header = component.querySelector<HTMLElement>('td[data-mr-row-index="0"][data-mr-column-index="1"]')!;
  expect(header.style.position).toBe("sticky");
  expect(header.style.top).toBe(`${-24 / zoom}px`);
  expect(component.querySelector<HTMLElement>('td[data-mr-row-index="1"][data-mr-column-index="1"]')!.style.position).toBe("absolute");
  expect(f.pageBox).not.toHaveBeenCalled();
  f.scope.stop();
});

it("uses the full rendered height of a first-row merged header when clamping at the grid bottom", () => {
  const f = fixture(), px = 96 / 25.4;
  const input: RenderPlan = { schemaVersion: "merged-header-band", pages: [{ pageWidthMm: 120, pageHeightMm: 240, components: [{
    kind: "rect", leftMm: 10, topMm: 10, widthMm: 100, heightMm: 60,
    grid: { colWidthsMm: [50, 50], rowHeightsMm: [10, 20, 30], cells: [[{ text: "Merged", rowSpan: 2 }, { text: "Header" }], [{ text: "Body" }], [{ text: "Last" }, { text: "Row" }]] }
  }] }] };
  f.planRef.value = input; f.holder.replaceChildren(renderPage(input.pages[0]!, 96, {}, document));
  f.frozen.refresh();
  const component = f.holder.querySelector<HTMLElement>("[data-mr-component-index]")!;
  const shorter = component.querySelector<HTMLElement>('td[data-mr-row-index="0"][data-mr-column-index="1"]')!;
  expect(parseFloat(shorter.style.marginBottom)).toBeCloseTo(20 * px);
  f.resize(140); f.frozen.refresh();
  expect(component.querySelector(".mrp-cell-header-frozen")).toBeNull();
  expect(component.querySelector(".mrp-cell-column-frozen")).not.toBeNull();
  f.scope.stop();
});

it("keeps an unfrozen lane when the requested columns exceed viewport capacity", () => {
  const f = fixture();
  f.options.frozenColumns = 2;
  f.resize(500, 380);
  f.zoom.value = 1.5;
  f.frozen.refresh();
  expect(f.root.querySelectorAll(".mrp-cell-column-frozen")).toHaveLength(51);
  expect(f.root.querySelectorAll('.mrp-cell-column-frozen[data-mr-column-index="1"]')).toHaveLength(0);
  f.resize(500, 2000);
  f.frozen.refresh();
  expect(f.root.querySelectorAll(".mrp-cell-column-frozen")).toHaveLength(102);
  f.scope.stop();
});
