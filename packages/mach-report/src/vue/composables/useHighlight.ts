/**
 * 预览内文本高亮（搜索命中标记）：
 * - highlightTextNodes：TreeWalker 找文本节点，命中片段包 <mark class="mrp-hit">
 * - clearHighlights：拆包还原（避免重复高亮叠加）
 * 纯 DOM 操作，虚拟化窗口外的页不处理（随窗口重建自然清理）。
 */

import { scanTextMatches } from "./text-matches";

const HIT_CLASS = "mrp-hit";
const TEXT_CLASS = "mrp-hit-text";

/** Resolve a mounted highlight within its logical component/cell, independent of clipped DOM order. */
export function findSearchHighlight(holder: Element | null | undefined, target: { componentIndex: number; rowIndex?: number; columnIndex?: number; occurrence: number } | undefined, occurrence: number): HTMLElement | undefined {
  const component = target && holder?.querySelector(`[data-mr-component-index="${target.componentIndex}"]`);
  const scope = target?.rowIndex !== undefined && target.columnIndex !== undefined
    ? component?.querySelector(`td[data-mr-row-index="${target.rowIndex}"][data-mr-column-index="${target.columnIndex}"]`)
    : component ?? holder;
  return scope?.querySelectorAll<HTMLElement>(`mark.${HIT_CLASS}`)[target?.occurrence ?? occurrence];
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

export function highlightTextNodes(root: HTMLElement, query: string): number {
  const q = query.trim();
  if (!q) return 0;
  const lower = q.toLowerCase();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = (node as Text).parentElement;
      // 跳过已有标记与脚本样式
      if (!parent || parent.closest("mark") || /^(SCRIPT|STYLE)$/.test(parent.tagName)) {
        return NodeFilter.FILTER_REJECT;
      }
      return (node.nodeValue ?? "").toLowerCase().includes(lower)
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    }
  });

  const targets: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) targets.push(n as Text);

  let count = 0;
  for (const node of targets) {
    const text = node.nodeValue ?? "";
    const parent = node.parentElement;
    if (!parent) continue;
    const frag = document.createDocumentFragment();
    let cursor = 0;
    count += scanTextMatches(text, lower, (start, end) => {
      if (start > cursor) frag.appendChild(document.createTextNode(text.slice(cursor, start)));
      const mark = document.createElement("mark");
      mark.className = HIT_CLASS;
      mark.textContent = text.slice(start, end);
      frag.appendChild(mark);
      cursor = end;
    });
    if (cursor < text.length) frag.appendChild(document.createTextNode(text.slice(cursor)));
    // A plain cell's payload is a column flex container. Keep the original single
    // text item: otherwise each mark becomes a separate flex row and changes layout.
    if (parent.classList.contains("mr-cell-content")) {
      const wrapper = node.ownerDocument.createElement("span"); wrapper.className = TEXT_CLASS;
      wrapper.style.cssText = "all:unset;display:block";
      wrapper.append(frag); parent.replaceChild(wrapper, node);
    } else parent.replaceChild(frag, node);
  }
  return count;
}
