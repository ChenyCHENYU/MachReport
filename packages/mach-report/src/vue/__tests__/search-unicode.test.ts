import { afterEach, describe, expect, it, vi } from "vitest";
import { effectScope, shallowRef, type EffectScope } from "vue";
import { renderPage, type RenderPlan } from "../../index";
import { clearHighlights, findSearchHighlight, highlightTextNodes, setSearchHighlightCurrent } from "../composables/useHighlight";
import { useReportSearch } from "../composables/useReportSearch";
import { scanTextMatches } from "../composables/text-matches";

const scopes: EffectScope[] = [];
afterEach(() => { scopes.splice(0).forEach(scope => scope.stop()); vi.useRealTimers(); });

describe("case-insensitive source ranges", () => {
  it.each([
    ["İXA", "x", ["X"]],
    ["等级 İDATA", "data", ["DATA"]],
    ["İİ", "İ", ["İ", "İ"]],
    ["i\u0307 İ", "İ", ["i\u0307", "İ"]],
    ["İİİ", "\u0307i", ["İİ"]],
    ["İ😀等级İDATA", "😀等级", ["😀等级"]],
    ["İ𐐀𐐀", "𐐨", ["𐐀", "𐐀"]],
    ["数据 A\u0301 等级 a\u0301", "a\u0301", ["A\u0301", "a\u0301"]],
    ["ΟΣ 甲ΟΣ", "ΟΣ", ["ΟΣ", "ΟΣ"]],
    ["S316LE，0，钢钢", "钢", ["钢", "钢"]],
    ["Grade grade", "GRADE", ["Grade", "grade"]]
  ] as const)("marks the original characters in %s for %s", (text, query, expected) => {
    const root = document.createElement("div"); root.textContent = text;
    const count = highlightTextNodes(root, query);
    expect([...root.querySelectorAll("mark")].map(mark => mark.textContent)).toEqual(expected);
    expect(count).toBe(expected.length);
    expect(scanTextMatches(text, query.toLowerCase())).toBe(count);
    expect(root.textContent).toBe(text);
    clearHighlights(root);
    expect(root.textContent).toBe(text);
    expect(root.querySelectorAll("mark")).toHaveLength(0);
    expect(highlightTextNodes(root, query)).toBe(count);
  });

  it("does not produce a range for empty or absent queries", () => {
    const visit = vi.fn();
    expect(scanTextMatches("İDATA", "", visit)).toBe(0);
    expect(scanTextMatches("İDATA", "other", visit)).toBe(0);
    expect(visit).not.toHaveBeenCalled();
  });

  it("clears repeated hits with a single normalization of each styled run", () => {
    const root = document.createElement("div");
    const first = document.createElement("strong"), second = document.createElement("em");
    first.textContent = "钢材 ".repeat(256);
    second.textContent = "钢卷 ".repeat(256);
    root.append(first, second);
    const original = root.innerHTML;
    expect(highlightTextNodes(root, "钢")).toBe(512);
    const firstNormalize = vi.spyOn(first, "normalize"), secondNormalize = vi.spyOn(second, "normalize");
    clearHighlights(root);
    expect(root.innerHTML).toBe(original);
    expect(first.childNodes).toHaveLength(1);
    expect(second.childNodes).toHaveLength(1);
    expect(firstNormalize).toHaveBeenCalledTimes(1);
    expect(secondNormalize).toHaveBeenCalledTimes(1);
  });

  it("preserves markup boundaries and avoids changing existing marks, scripts and styles", () => {
    const root = document.createElement("div");
    root.innerHTML = '<span>İDATA</span><b> data</b><script>DATA</script><style>DATA</style><mark>DATA</mark>';
    const before = root.textContent;
    expect(highlightTextNodes(root, "data")).toBe(2);
    expect(root.querySelector("span mark")?.textContent).toBe("DATA");
    expect(root.querySelector("b mark")?.textContent).toBe("data");
    expect(root.querySelectorAll("mark mark")).toHaveLength(0);
    expect(root.textContent).toBe(before);
  });
});

describe("Unicode search navigation and DOM agreement", () => {
  it("finds contiguous copy across styled runs as a single occurrence without crossing paragraphs or cells", async () => {
    vi.useFakeTimers();
    const richParagraphs = [
      { segments: [{ text: "炉批A019 | 炉", style: { bold: true } }, { text: "批A", style: { italic: true } }, { kind: "field" as const, field: "019" }] },
      { segments: [{ text: "炉批" }] },
      { segments: [{ text: "A019" }] }
    ];
    const plan: RenderPlan = { schemaVersion: "rich-search", pages: [{ pageWidthMm: 100, pageHeightMm: 100, components: [{
      kind: "rect", leftMm: 0, topMm: 0, widthMm: 95, heightMm: 30,
      grid: { cells: [[{ richParagraphs }], [{ text: "炉批" }, { text: "A019" }]] }
    }] }] };
    const scope = effectScope(); scopes.push(scope);
    const search = scope.run(() => useReportSearch({ plan: shallowRef(plan), gotoPage: vi.fn(), debounceMs: 0, highlight: highlightTextNodes, clearHighlights }))!;
    const page = renderPage(plan.pages[0]!, 96, {}, document);
    const original = page.innerHTML;
    const query = "炉批a019";
    search.onInput(query); await vi.runAllTimersAsync();
    expect(search.matchCount.value).toBe(2);
    expect(highlightTextNodes(page, query)).toBe(2);
    expect(highlightTextNodes(page, query)).toBe(0);
    expect([...page.querySelectorAll("mark")].map(mark => mark.textContent)).toEqual(["炉批A019", "炉", "批A", "019"]);
    expect(findSearchHighlight(page, search.activeMatch.value!.target, 0)?.textContent).toBe("炉批A019");

    search.onNav(1);
    expect(search.activeMatch.value?.target).toEqual({ componentIndex: 0, rowIndex: 0, columnIndex: 0, occurrence: 1 });
    const anchor = findSearchHighlight(page, search.activeMatch.value!.target, 1)!;
    expect(anchor.textContent).toBe("炉");
    expect(anchor.parentElement?.style.fontWeight).toBe("700");
    expect(page.querySelector<HTMLElement>("mark.mrp-hit-continuation")?.parentElement?.style.fontStyle).toBe("italic");
    setSearchHighlightCurrent(anchor, true);
    expect(page.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
    expect(page.querySelectorAll("mark.mrp-hit-continuation-current")).toHaveLength(2);
    setSearchHighlightCurrent(anchor, false);
    expect(page.querySelector("mark.mrp-hit-continuation-current")).toBeNull();
    clearHighlights(page);
    expect(page.innerHTML).toBe(original);
  });

  it("counts and navigates every real mark across pages and repeated cell text", async () => {
    vi.useFakeTimers();
    const base = { kind: "rect" as const, leftMm: 0, topMm: 0, widthMm: 80, heightMm: 10 };
    const plan: RenderPlan = { schemaVersion: "unicode-search", pages: [
      { pageWidthMm: 100, pageHeightMm: 100, components: [{ ...base, grid: { cells: [[{ richParagraphs: [{ segments: [{ text: "İDATA" }, { text: " - İDATA" }] }] }]] } }] },
      { pageWidthMm: 100, pageHeightMm: 100, components: [{ kind: "text", leftMm: 0, topMm: 0, widthMm: 80, heightMm: 10, text: "İdata" }] }
    ] };
    const source = shallowRef<RenderPlan | null>(plan), scope = effectScope(); scopes.push(scope);
    const goto = vi.fn();
    const search = scope.run(() => useReportSearch({ plan: source, gotoPage: goto, debounceMs: 0, highlight: highlightTextNodes, clearHighlights }))!;
    const pages = plan.pages.map(page => renderPage(page, 96, {}, document));
    search.onInput("data"); await vi.runAllTimersAsync();
    const marked = pages.reduce((count, page) => count + highlightTextNodes(page, "data"), 0);
    expect(search.matchCount.value).toBe(marked); expect(marked).toBe(3);
    for (let index = 0; index < marked; index++) {
      const match = search.activeMatch.value!;
      expect(search.matchIndex.value).toBe(index);
      expect(findSearchHighlight(pages[match.pageIndex], match.target, match.occurrence)?.textContent?.toLowerCase()).toBe("data");
      search.onNav(1);
    }
    expect(search.matchIndex.value).toBe(0); search.onNav(-1);
    expect(search.matchIndex.value).toBe(2); expect(goto).toHaveBeenLastCalledWith(2);
    search.onInput("not found"); await vi.runAllTimersAsync();
    expect(search.matchCount.value).toBe(0); expect(search.activeMatch.value).toBeNull();
  });

  it("does not publish an expanded-case result after replacement, cancellation or disposal", async () => {
    vi.useFakeTimers();
    const make = (text: string): RenderPlan => ({ schemaVersion: "unicode-cancel", pages: [{ pageWidthMm: 100, pageHeightMm: 100, components: [{ kind: "text", leftMm: 0, topMm: 0, widthMm: 80, heightMm: 10, text }] }] });
    const source = shallowRef<RenderPlan | null>(make("İDATA")), scope = effectScope(); scopes.push(scope);
    const goto = vi.fn();
    const search = scope.run(() => useReportSearch({ plan: source, gotoPage: goto, debounceMs: 200, highlight: highlightTextNodes, clearHighlights }))!;
    search.onInput("data"); source.value = make("other"); await vi.runAllTimersAsync();
    expect(search.matchCount.value).toBe(0); expect(goto).not.toHaveBeenCalled();
    search.onInput("other"); search.reset(); await vi.runAllTimersAsync(); expect(search.matchCount.value).toBe(0);
    search.onInput("other"); scope.stop(); await vi.runAllTimersAsync(); expect(goto).not.toHaveBeenCalled();
  });
});
