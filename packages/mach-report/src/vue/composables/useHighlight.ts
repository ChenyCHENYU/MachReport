/**
 * 预览内文本高亮（搜索命中标记）：
 * - highlightTextNodes：按原始文本节点着色，同段落的富文本片段共享逻辑命中
 * - clearHighlights：拆包还原（避免重复高亮叠加）
 * 纯 DOM 操作，虚拟化窗口外的页不处理（随窗口重建自然清理）。
 */

import { scanTextMatches } from "./text-matches";

const HIT_CLASS = "mrp-hit";
const CONTINUATION_CLASS = "mrp-hit-continuation";
const TEXT_CLASS = "mrp-hit-text";
const continuations = new WeakMap<HTMLElement, HTMLElement[]>();

/** Resolve a mounted highlight within its logical component/cell, independent of clipped DOM order. */
export function findSearchHighlight(holder: Element | null | undefined, target: { componentIndex: number; rowIndex?: number; columnIndex?: number; occurrence: number } | undefined, occurrence: number): HTMLElement | undefined {
  const component = target && holder?.querySelector(`[data-mr-component-index="${target.componentIndex}"]`);
  const scope = target?.rowIndex !== undefined && target.columnIndex !== undefined
    ? component?.querySelector(`td[data-mr-row-index="${target.rowIndex}"][data-mr-column-index="${target.columnIndex}"]`)
    : component ?? holder;
  return scope?.querySelectorAll<HTMLElement>(`mark.${HIT_CLASS}:not(.${CONTINUATION_CLASS})`)[target?.occurrence ?? occurrence];
}

export function setSearchHighlightCurrent(mark: HTMLElement, active: boolean): void {
  mark.classList.toggle("mrp-hit-current", active);
  if (active) mark.setAttribute("aria-current", "true");
  else mark.removeAttribute("aria-current");
  continuations.get(mark)?.forEach(part => part.classList.toggle("mrp-hit-continuation-current", active));
}

export function clearHighlights(root: HTMLElement): void {
  const marks = root.querySelectorAll(`mark.${HIT_CLASS}`);
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    mark.remove();
    parent.normalize();
  });
  root.querySelectorAll(`span.${TEXT_CLASS}`).forEach(wrapper => {
    const parent = wrapper.parentNode;
    if (!parent) return;
    while (wrapper.firstChild) parent.insertBefore(wrapper.firstChild, wrapper);
    wrapper.remove(); parent.normalize();
  });
}

function prepareHighlight(node: Text) {
  const text = node.data, doc = node.ownerDocument, fragment = doc.createDocumentFragment();
  let cursor = 0;
  function add(start: number, end: number): HTMLElement {
    if (start > cursor) fragment.append(text.slice(cursor, start));
    const mark = doc.createElement("mark");
    mark.className = HIT_CLASS;
    mark.textContent = text.slice(start, end);
    fragment.append(mark);
    cursor = end;
    return mark;
  }
  function finish(): void {
    const parent = node.parentElement;
    if (!parent || !cursor) return;
    if (cursor < text.length) fragment.append(text.slice(cursor));
    // A plain cell's payload is a column flex container. Keep the original single
    // text item: otherwise each mark becomes a separate flex row and changes layout.
    if (parent.classList.contains("mr-cell-content")) {
      const wrapper = doc.createElement("span"); wrapper.className = TEXT_CLASS;
      wrapper.style.cssText = "all:unset;display:block";
      wrapper.append(fragment); node.replaceWith(wrapper);
    } else node.replaceWith(fragment);
  }
  return { add, finish };
}

interface RichRun { node: Text; start: number; end: number; highlight?: ReturnType<typeof prepareHighlight> }

function richRuns(paragraph: HTMLElement): RichRun[] {
  let end = 0;
  const runs: RichRun[] = [];
  for (const segment of paragraph.children) {
    const node = segment.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE || !node.nodeValue) continue;
    const start = end;
    end += node.nodeValue.length;
    runs.push({ node: node as Text, start, end });
  }
  return runs;
}

function highlightRichParagraph(paragraph: HTMLElement, query: string): number {
  // Viewport updates can revisit an already highlighted paragraph.
  if (paragraph.querySelector("mark")) return 0;
  let runs: RichRun[] | undefined;
  let index = 0;
  const count = scanTextMatches(paragraph.textContent ?? "", query, (start, end) => {
    // Only matched paragraphs need offsets back into the rendered segments.
    const matchedRuns = runs ??= richRuns(paragraph);
    while (index < matchedRuns.length && matchedRuns[index]!.end <= start) index++;
    let anchor: HTMLElement | undefined;
    for (let runIndex = index; runIndex < matchedRuns.length; runIndex++) {
      const run = matchedRuns[runIndex]!;
      if (run.start >= end) break;
      const highlight = run.highlight ??= prepareHighlight(run.node);
      const mark = highlight.add(Math.max(start, run.start) - run.start, Math.min(end, run.end) - run.start);
      if (!anchor) { anchor = mark; continue; }
      mark.classList.add(CONTINUATION_CLASS);
      const parts = continuations.get(anchor);
      if (parts) parts.push(mark);
      else continuations.set(anchor, [mark]);
    }
  });
  runs?.forEach(run => run.highlight?.finish());
  return count;
}

export function highlightTextNodes(root: HTMLElement, query: string): number {
  const lower = query.trim().toLowerCase();
  if (!lower) return 0;
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  const paragraphs = new Set<HTMLElement>();
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const parent = node.parentElement;
    if (!parent || parent.closest("mark") || /^(SCRIPT|STYLE)$/.test(parent.tagName)) continue;
    const paragraph = parent.classList.contains("mr-segment") ? parent.parentElement : null;
    if (paragraph?.classList.contains("mr-paragraph")) paragraphs.add(paragraph);
    else if (node.data.toLowerCase().includes(lower)) targets.push(node);
  }

  let count = 0;
  for (const node of targets) {
    const highlight = prepareHighlight(node);
    count += scanTextMatches(node.data, lower, highlight.add);
    highlight.finish();
  }
  for (const paragraph of paragraphs) count += highlightRichParagraph(paragraph, lower);
  return count;
}
