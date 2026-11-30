import type { PlanComponent, PlanPage } from "@agile-team/mach-report";
import { frozenHeaderHeight } from "../../render/frozen-headers";

interface MountedComponent { element: HTMLElement; component: PlanComponent }
const PX_PER_MM = 96 / 25.4;
const MAX_CONTEXT_ITEMS = 4;
const MAX_CONTEXT_PREFIX_MM = 32;
const pixels = (mm: number): string => `${mm * PX_PER_MM}px`;

/** A compact, contiguous text prefix may travel with the first wide-table header. */
function leadingContext(page: PlanPage, headerIndex: number): number[] {
  if (page.layout !== "wide" || headerIndex < 1 || headerIndex > MAX_CONTEXT_ITEMS) return [];
  const header = page.components[headerIndex]!;
  const first = page.components[0]!;
  const prefixHeight = header.topMm - first.topMm;
  if (prefixHeight > MAX_CONTEXT_PREFIX_MM) return [];
  const result: number[] = [];
  let bottom = 0;
  for (let index = 0; index < headerIndex; index++) {
    const item = page.components[index]!;
    if (item.kind !== "text" || item.imageData || item.style?.rotateDeg || item.topMm < bottom) return [];
    bottom = item.topMm + item.heightMm;
    result.push(index);
  }
  return bottom <= header.topMm ? result : [];
}

function mountRail(end: number, header: MountedComponent, context: readonly MountedComponent[], inset: number): () => void {
  const first = context[0] ?? header;
  const start = first.component.topMm;
  const height = header.component.topMm + header.component.heightMm - start;
  const rail = first.element.ownerDocument.createElement("div");
  rail.className = "mrp-header-rail";
  rail.style.top = pixels(start);
  rail.style.height = pixels(Math.max(height, end - start));
  const sticky = rail.ownerDocument.createElement("div");
  sticky.className = "mrp-header-sticky";
  sticky.classList.toggle("mrp-header-with-context", context.length > 0);
  sticky.style.top = `${-inset}px`;
  sticky.style.height = pixels(height);
  sticky.style.setProperty("--mrp-header-left", header.element.style.left);
  sticky.style.setProperty("--mrp-header-width", header.element.style.width);
  rail.append(sticky);
  first.element.before(rail);
  const members = [...context, header].map(({ element, component }, index) => {
    const originalTop = element.style.top, originalPointer = element.style.pointerEvents;
    const isContext = index < context.length;
    if (isContext) element.classList.add("mrp-frozen-header-content");
    element.style.top = pixels(component.topMm - start);
    element.style.pointerEvents = "auto";
    sticky.append(element);
    return { element, originalTop, originalPointer, isContext };
  });
  return () => {
    for (const { element, originalTop, originalPointer, isContext } of members) {
      element.style.top = originalTop;
      element.style.pointerEvents = originalPointer;
      if (isContext) element.classList.remove("mrp-frozen-header-content");
    }
    rail.replaceWith(...members.map(({ element }) => element));
  };
}

/** Track each table section independently so a previous header cannot claim a following table's rows. */
function tableSectionEnds(page: PlanPage): Map<number, { bottom: number }> {
  const active = new Map<string, { bottom: number }>(), sections = new Map<number, { bottom: number }>();
  page.components.forEach((component, index) => {
    const table = component.table;
    if (!table) return;
    const bottom = component.topMm + component.heightMm;
    if (table.role === "header") {
      const section = { bottom };
      sections.set(index, section);
      active.set(table.id, section);
    } else {
      const section = active.get(table.id);
      if (section) section.bottom = Math.max(section.bottom, bottom);
    }
  });
  // Keep the original handoff at the paper edge if the remainder of the page is only margin.
  if (sections.size === 1) {
    const section = sections.values().next().value!;
    if (!page.components.some(component => !component.table && component.topMm >= section.bottom)) section.bottom = page.pageHeightMm;
  }
  return sections;
}

export function freezeTableHeaders(page: PlanPage, elements: ReadonlyMap<number, HTMLElement>, heightLimit: number, includeContext: boolean, inset: number, thresholds: number[]): Array<() => void> {
  let sections: ReturnType<typeof tableSectionEnds> | undefined;
  const restore: Array<() => void> = [];
  for (const [index, element] of elements) {
    const component = page.components[index]!;
    if (!component.grid) continue;
    const header = frozenHeaderHeight(component);
    if (!header) continue;
    thresholds.push(header);
    const prefix = includeContext ? leadingContext(page, index) : [];
    const context = prefix.every(index => elements.has(index))
      ? prefix.map(index => ({ element: elements.get(index)!, component: page.components[index]! })) : [];
    const combined = context.length ? component.topMm + header - context[0]!.component.topMm : header;
    if (combined !== header) thresholds.push(combined);
    if (header > heightLimit) continue;
    const end = Math.min(page.pageHeightMm, (sections ??= tableSectionEnds(page)).get(index)?.bottom ?? page.pageHeightMm);
    restore.push(mountRail(end, { element, component }, combined <= heightLimit ? context : [], inset));
  }
  return restore;
}
