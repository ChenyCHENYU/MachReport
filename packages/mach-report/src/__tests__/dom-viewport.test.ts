import { describe, expect, it } from "vitest";
import { createPageViewportRenderer, renderPage } from "../render/dom";
import { resolveGridLayout } from "../render/grid-geometry";
import { createGridViewportIndex, checkedViewport } from "../render/viewport-index";
import { patchPreviewGridText } from "../render/preview-grid-delta";
import { getReportCellContext } from "../editing/context";
import { applyReportSourceMetadata } from "../editing/result";
import { sourceDatasetKey } from "../editing/session-data";
import type { GridCell, PlanComponent, PlanPage } from "../schema/render-plan";
function page(): PlanPage {
  return { layout: "wide", pageWidthMm: 2000, pageHeightMm: 1000, components: [{ kind: "rect", leftMm: 10, topMm: 10, widthMm: 2000, heightMm: 1000,
    grid: { colWidthsMm: Array(200).fill(10), rowHeightsMm: Array(100).fill(10), cells: Array.from({ length: 100 }, (_, row) => Array.from({ length: 200 }, (_, column) => ({ text: `${row}:${column}` }))) } }] };
}
function editFixture(): PlanPage {
  const title: PlanComponent = { kind: "text", leftMm: 1, topMm: 1, widthMm: 200, heightMm: 10, text: "Title" };
  const body: PlanComponent = { kind: "rect", leftMm: 0, topMm: 15, widthMm: 2000, heightMm: 10,
    table: { id: "data", role: "body", rowIndex: 0, columnKeys: Array.from({ length: 200 }, (_, column) => "field" + column),
      source: { datasetId: "detail", rowKey: "row", revision: 1, sourceToken: "first" } },
    grid: { colWidthsMm: Array<number>(200).fill(10), cells: [Array.from({ length: 200 }, (_, column) => ({ text: "C" + column, value: "C" + column }))] } };
  return { layout: "wide", pageWidthMm: 2050, pageHeightMm: 100, components: [title, body] };
}
function withTextEdits(before: PlanPage, edits: ReadonlyArray<readonly [number, Partial<GridCell>]>): PlanPage {
  const [title, body] = before.components, grid = body!.grid!, row = [...grid.cells[0]!];
  for (const [column, edit] of edits) row[column] = { ...row[column], ...edit };
  return { ...before, components: [title!, { ...body!, grid: { ...grid, cells: [row] } }] };
}
describe("two-dimensional preview window", () => {
  it("shares only empty styled prototypes across repeated list rows and re-entry", () => {
    const input = editFixture(), firstRow = input.components[1]!;
    const second = structuredClone(firstRow);
    second.topMm = 30;
    second.grid!.cells[0]![0]!.text = "second";
    input.components.push(second);
    const renderer = createPageViewportRenderer(input, 96, {}, document);
    const window = { leftMm: 0, topMm: 0, widthMm: 60, heightMm: 60 };
    renderer.update(window);
    const visible = () => [...renderer.element.querySelectorAll<HTMLElement>('td[data-mr-column-index="0"]')];
    const [a, b] = visible();
    expect(a!.textContent).toBe("C0");
    expect(b!.textContent).toBe("second");
    a!.classList.add("custom");
    a!.setAttribute("aria-selected", "true");
    a!.style.position = "sticky";
    a!.querySelector(".mr-cell-content")!.append(document.createElement("input"));
    renderer.update({ ...window, leftMm: 2400 });
    renderer.update(window);
    expect(visible().map(cell => cell.textContent)).toEqual(["C0", "second"]);
    expect(renderer.element.querySelector("input,.custom,[aria-selected]")).toBeNull();
    for (const cell of visible()) expect(cell.style.position).toBe("absolute");
  });

  it("retains overlapping strokes and matches a fresh window after reverse scrolling and leaving the grid", () => {
    const input = editFixture();
    input.components[1]!.grid!.cells[0]![10]!.style = { borderColor: "#158040", lineWidthPt: 2 };
    const renderer = createPageViewportRenderer(input, 96, {}, document);
    const window = { leftMm: 70, topMm: 0, widthMm: 80, heightMm: 60 };
    const lines = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(".mr-grid-edge")];
    renderer.update(window);
    let previous = new Map(lines(renderer.element).map(line => [line.style.cssText, line]));
    expect(previous.size).toBeGreaterThan(5);
    for (const leftMm of [100, 70, 2500, 70]) {
      const current = { ...window, leftMm };
      expect(renderer.update(current)).toBe(true);
      expect(renderer.update(current)).toBe(false);
      const fresh = createPageViewportRenderer(input, 96, {}, document);
      fresh.update(current);
      const next = lines(renderer.element);
      expect(next.map(line => line.style.cssText)).toEqual(lines(fresh.element).map(line => line.style.cssText));
      const overlap = next.filter(line => previous.has(line.style.cssText));
      if (next.length && previous.size) expect(overlap.length).toBeGreaterThan(0);
      for (const line of overlap) expect(line === previous.get(line.style.cssText)).toBe(true);
      previous = new Map(next.map(line => [line.style.cssText, line]));
    }
  });

  it("unions frozen headers and columns with the window, keeping real cells and bounded DOM", () => {
    const input = page(), before = JSON.stringify(input), view = createPageViewportRenderer(input, 96, {}, document);
    const frozen = { frozenColumns: 2, freezeHeaders: true };
    view.update({ leftMm: 1000, topMm: 500, widthMm: 60, heightMm: 60 }, undefined, frozen);
    expect(view.element.querySelectorAll("td").length).toBeLessThan(250);
    expect(view.element.querySelector('td[data-mr-row-index="50"][data-mr-column-index="0"]')?.textContent).toBe("50:0");
    expect(view.element.querySelector('td[data-mr-row-index="0"][data-mr-column-index="100"]')?.textContent).toBe("0:100");
    const pinned = view.element.querySelector('td[data-mr-row-index="50"][data-mr-column-index="0"]');
    view.update({ leftMm: 1300, topMm: 500, widthMm: 60, heightMm: 60 }, undefined, frozen);
    expect(view.element.querySelector('td[data-mr-row-index="50"][data-mr-column-index="0"]')).toBe(pinned);
    expect(view.element.querySelectorAll("td").length).toBeLessThan(250);
    view.update({ leftMm: 1300, topMm: 500, widthMm: 60, heightMm: 60 }, undefined, { ...frozen, maxHeaderHeightMm: 5 });
    expect(view.element.querySelector('td[data-mr-row-index="0"]')).toBeNull();
    expect(view.element.querySelector('td[data-mr-row-index="50"][data-mr-column-index="0"]')).toBe(pinned);
    view.update({ leftMm: 1300, topMm: 500, widthMm: 60, heightMm: 60 });
    expect(view.element.querySelector('td[data-mr-row-index="50"][data-mr-column-index="0"]')).toBeNull();
    expect(JSON.stringify(input)).toBe(before);
  });
  it("renders only nearby cells and edges without changing complete output or source geometry", () => {
    const input = page(), before = JSON.stringify(input), view = createPageViewportRenderer(input, 96, {}, document);
    expect(view.update({ leftMm: 0, topMm: 0, widthMm: 60, heightMm: 60 })).toBe(true);
    expect(view.element.querySelectorAll("td").length).toBeLessThan(100);
    expect(view.element.querySelectorAll(".mr-grid-edge").length).toBeLessThan(40);
    expect(view.element.querySelector("table")?.getAttribute("aria-colcount")).toBe("200");
    expect(view.element.textContent).toContain("0:0"); expect(view.element.textContent).not.toContain("99:199");
    view.update({ leftMm: 1940, topMm: 940, widthMm: 60, heightMm: 60 });
    expect(view.element.textContent).toContain("99:199"); expect(view.element.querySelectorAll("td").length).toBeLessThan(150);
    expect(JSON.stringify(input)).toBe(before);
    expect(renderPage(input, 96, {}, document).querySelectorAll("td")).toHaveLength(20000);
  });
  it("keeps visible cells and a pinned offscreen editor while maintaining logical DOM order", () => {
    const view = createPageViewportRenderer(page(), 96, {}, document);
    document.body.append(view.element);
    try {
      const window = { leftMm: 100, topMm: 100, widthMm: 60, heightMm: 60 };
      view.update(window);
      const cell = view.element.querySelector<HTMLElement>('td[data-mr-row-index="10"][data-mr-column-index="10"]')!;
      const input = document.createElement("input"); cell.append(input); input.focus();
      expect(view.update(window)).toBe(false);
      view.update({ ...window, leftMm: 105 });
      expect(document.activeElement).toBe(input);
      view.update({ ...window, leftMm: 1500 }, { componentIndex: 0, rowIndex: 10, columnIndex: 10 });
      expect(document.activeElement).toBe(input); expect(cell.isConnected).toBe(true);
      const columns = [...cell.parentElement!.children].map(element => Number((element as HTMLElement).dataset.mrColumnIndex));
      expect(columns).toEqual([...columns].sort((a, b) => a - b));
    } finally { view.element.remove(); }
  });
  it("reuses only offscreen plain cells within one update and retargets text, geometry and addresses", () => {
    const view = createPageViewportRenderer(page(), 96, {}, document);
    view.update({ leftMm: 100, topMm: 100, widthMm: 60, heightMm: 60 });
    const before = new Set(view.element.querySelectorAll("td"));
    view.update({ leftMm: 1500, topMm: 100, widthMm: 60, heightMm: 60 });
    const after = [...view.element.querySelectorAll<HTMLTableCellElement>("td")];
    expect(after.length).toBe(before.size); expect(after.every(cell => before.has(cell))).toBe(true);
    for (const cell of after) {
      expect(Number(cell.dataset.mrColumnIndex)).toBeGreaterThan(100);
      expect(cell.textContent).toBe(`${cell.dataset.mrRowIndex}:${cell.dataset.mrColumnIndex}`);
      expect(cell.getAttribute("aria-colindex")).toBe(String(Number(cell.dataset.mrColumnIndex) + 1));
    }
  });
  it("keeps inferred numeric and text alignment separate when plain cells are recycled", () => {
    const source = page();
    source.components[0]!.grid!.cells = Array.from({ length: 100 }, (_, row) => Array.from({ length: 200 }, (_, column) => {
      const value = column < 100 ? row * 200 + column : `ID-${row}:${column}`;
      return { text: String(value), value };
    }));
    const view = createPageViewportRenderer(source, 96, {}, document);
    for (const leftMm of [100, 1500, 100]) {
      view.update({ leftMm, topMm: 100, widthMm: 60, heightMm: 60 });
      const cells = [...view.element.querySelectorAll<HTMLTableCellElement>("td")];
      expect(cells.length).toBeGreaterThan(0); expect(cells.length).toBeLessThan(150);
      for (const cell of cells) expect(cell.style.textAlign).toBe(leftMm < 1000 ? "center" : "left");
    }
  });
  it("does not recycle decorated frozen-row cells into ordinary data rows", () => {
    const view = createPageViewportRenderer(page(), 96, {}, document), frozen = { freezeHeaders: true };
    view.update({ leftMm: 100, topMm: 100, widthMm: 60, heightMm: 60 }, undefined, frozen);
    const headers = [...view.element.querySelectorAll<HTMLElement>('td[data-mr-row-index="0"]')];
    for (const header of headers) { header.style.zIndex = "7"; header.style.transform = "translate3d(0,100px,0)"; }
    view.update({ leftMm: 1500, topMm: 100, widthMm: 60, heightMm: 60 }, undefined, frozen);
    const cells = [...view.element.querySelectorAll<HTMLElement>("td")];
    expect(headers.every(header => !cells.includes(header))).toBe(true);
    expect(cells.every(cell => !cell.style.transform && !cell.style.zIndex)).toBe(true);
  });

  it("updates edge visibility when a giant merged cell remains the same and uses complete geometry for rotated grids", () => {
    const merged: PlanPage = { pageWidthMm: 1000, pageHeightMm: 1000, components: [{ kind: "rect", leftMm: 0, topMm: 0, widthMm: 1000, heightMm: 1000, grid: { cells: [[{ text: "merged", style: { borderTop: true, borderLeft: true } }]] } }] };
    const view = createPageViewportRenderer(merged, 96, {}, document);
    view.update({ leftMm: 400, topMm: 400, widthMm: 20, heightMm: 20 });
    expect(view.element.querySelectorAll(".mr-grid-edge")).toHaveLength(0);
    expect(view.update({ leftMm: 0, topMm: 0, widthMm: 20, heightMm: 20 })).toBe(true);
    expect(view.element.querySelectorAll(".mr-grid-edge").length).toBeGreaterThan(0);
    const rotated = page(); rotated.components[0]!.style = { rotateDeg: 30 };
    const complete = createPageViewportRenderer(rotated, 96, {}, document);
    complete.update({ leftMm: 0, topMm: 0, widthMm: 20, heightMm: 20 });
    expect(complete.element.querySelectorAll("td")).toHaveLength(20000);
  });
  it("includes merged anchors outside both window axes and rejects invalid windows", () => {
    const layout = resolveGridLayout({ cells: [[{ text: "merged", colSpan: 3, rowSpan: 3 }], [], [], [{ text: "end" }]], colWidthsMm: [10, 10, 10], rowHeightsMm: [10, 10, 10, 10] }, 30, 40);
    const index = createGridViewportIndex(layout);
    const intersecting = { leftMm: 24, topMm: 24, widthMm: 1, heightMm: 1 };
    expect([...index.cells([intersecting, { ...intersecting, topMm: 5 }])].map(box => box.cell.text)).toEqual(["merged"]);
    expect(index.cells([{ leftMm: 100, topMm: 100, widthMm: 1, heightMm: 1 }]).size).toBe(0);
    expect(() => checkedViewport({ leftMm: NaN, topMm: 0, widthMm: 10, heightMm: 10 })).toThrow(RangeError);
    expect(() => checkedViewport({ leftMm: 0, topMm: 0, widthMm: -1, heightMm: 10 })).toThrow(RangeError);
  });

  it("patches proven plain text changes without replacing viewport nodes and retains offscreen changes", () => {
    const initial = editFixture(), view = createPageViewportRenderer(initial, 96, {}, document);
    const window = { leftMm: 0, topMm: 0, widthMm: 60, heightMm: 60 }, frozen = { frozenColumns: 2, freezeHeaders: true };
    view.update(window, undefined, frozen);
    const first = view.element.querySelector('td[data-mr-column-index="0"]')!;
    const neighbor = view.element.querySelector('td[data-mr-column-index="1"]')!;
    const edge = view.element.querySelector(".mr-grid-edge");
    const mounted = view.element.querySelectorAll("td").length;
    const before = JSON.stringify(initial);
    const later = withTextEdits(initial, [[0, { text: "edited", value: "edited" }], [180, { text: "offscreen", value: "offscreen" }]]);
    expect(view.element.querySelector('td[data-mr-column-index="180"]')).toBeNull();
    expect(patchPreviewGridText(view.element, initial, later)).toBe(true);
    expect(view.element.querySelectorAll("td")).toHaveLength(mounted);
    expect(view.element.querySelector('td[data-mr-column-index="0"]')).toBe(first);
    expect(view.element.querySelector('td[data-mr-column-index="1"]')).toBe(neighbor);
    expect(view.element.querySelector(".mr-grid-edge")).toBe(edge);
    expect(first.textContent).toBe("edited");
    expect(JSON.stringify(initial)).toBe(before);
    view.update({ ...window, leftMm: 1800 }, undefined, frozen);
    expect(view.element.querySelector('td[data-mr-column-index="180"]')?.textContent).toBe("offscreen");
    const next = withTextEdits(later, [[0, { text: "edited again", value: "edited again" }]]);
    expect(patchPreviewGridText(view.element, later, next)).toBe(true);
    expect(first.textContent).toBe("edited again");
    const complete = renderPage(next, 96, {}, document);
    const rendered = complete.querySelector<HTMLElement>('td[data-mr-column-index="0"]')!;
    expect(rendered.getAttribute("style")).toBe(first.getAttribute("style"));
    expect(rendered.textContent).toBe(first.textContent);
  });

  it("uses the complete rendering path for value alignment, corner geometry, rich content and active targets", () => {
    const initial = editFixture(), element = renderPage(initial, 96, {}, document);
    const first = element.querySelector('td[data-mr-column-index="0"]')!;
    const next = withTextEdits(initial, [[0, { text: "local", value: "local" }]]);
    expect(patchPreviewGridText(element, initial, next)).toBe(true);
    expect(first.textContent).toBe("local");
    for (const edit of [{ value: 12, text: "12" }, { colSpan: 2 }, { formula: "A2" }, { richParagraphs: [] }, { style: { backgroundColor: "#fff" } }]) {
      const incompatible = withTextEdits(next, [[0, edit]]);
      expect(patchPreviewGridText(element, next, incompatible)).toBe(false);
    }
    expect(patchPreviewGridText(element, next, { ...next, pageHeightMm: 110 })).toBe(false);
    expect(patchPreviewGridText(element, next, structuredClone(next))).toBe(false);
    const editor = document.createElement("input");
    element.querySelector('td[data-mr-column-index="1"]')!.append(editor);
    const mutations = withTextEdits(next, [[0, { text: "valid" }], [1, { text: "editing" }]]);
    expect(patchPreviewGridText(element, next, mutations)).toBe(false);
    expect(first.textContent).toBe("local");
    expect(editor.parentNode).toBe(element.querySelector('td[data-mr-column-index="1"]'));
  });

  it("preserves receipt-only fragments and resolves subsequent edits against the committed source metadata", () => {
    const first = editFixture(), second = editFixture();
    second.components[1]!.table!.source!.rowKey = "other";
    second.components[1]!.table!.rowIndex = 1;
    const before = { schemaVersion: "test", pages: [first, second] };
    const edited = { ...before, pages: [withTextEdits(first, [[0, { text: "new value", value: "new value" }]]), second] };
    const updated = applyReportSourceMetadata(edited, new Map([[sourceDatasetKey({ datasetId: "detail" }), { revision: 2, sourceToken: "second" }]]));
    for (const [pageIndex, page] of before.pages.entries()) {
      const view = createPageViewportRenderer(page, 96, {}, document);
      view.update({ leftMm: 0, topMm: 0, widthMm: 60, heightMm: 60 });
      const cell = view.element.querySelector("td")!;
      expect(patchPreviewGridText(view.element, page, updated.pages[pageIndex]!)).toBe(true);
      expect(view.element.querySelector("td")).toBe(cell);
      expect(cell.textContent).toBe(pageIndex ? "C0" : "new value");
      const address = { pageIndex, componentIndex: 1, rowIndex: 0, columnIndex: 0 };
      expect(getReportCellContext(updated, address)?.source).toMatchObject({ datasetId: "detail", rowKey: pageIndex ? "other" : "row", revision: 2, sourceToken: "second" });
      expect(getReportCellContext(before, address)?.source).toMatchObject({ revision: 1, sourceToken: "first" });
    }
    const accepted = updated.pages[0]!, body = accepted.components[1]!;
    const unrelated = { ...accepted, components: [accepted.components[0]!, {
      ...body, table: { ...body.table!, source: { ...body.table!.source!, rowKey: "unrelated" } }
    }] };
    expect(patchPreviewGridText(renderPage(first, 96, {}, document), first, unrelated)).toBe(false);
  });
});
