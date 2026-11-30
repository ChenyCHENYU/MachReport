import type { PlanComponent, PlanPage } from "@agile-team/mach-report";

interface MountedComponent { element: HTMLElement; component: PlanComponent }
const PX_PER_MM = 96 / 25.4;
const MAX_CONTEXT_ITEMS = 4;
const MAX_CONTEXT_PREFIX_MM = 32;
const pixels = (mm: number): string => `${mm * PX_PER_MM}px`;

/** A compact, contiguous text prefix may travel with the first wide-table header. */
function leadingContext(page: PlanPage, headerIndex: number, heightLimit: number): number[] {
  if (heightLimit <= 0 || page.layout !== "wide" || headerIndex < 1 || headerIndex > MAX_CONTEXT_ITEMS) return [];
  const header = page.components[headerIndex]!;
  const first = page.components[0]!;
  const prefixHeight = header.topMm - first.topMm;
  // Wrapped column labels may make the header taller without making the text prefix less compact.
  if (prefixHeight > MAX_CONTEXT_PREFIX_MM || prefixHeight + header.heightMm > heightLimit) return [];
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

function mountRail(page: PlanPage, header: MountedComponent, context: readonly MountedComponent[], inset: number): () => void {
  const first = context[0] ?? header;
  const start = first.component.topMm;
  const height = header.component.topMm + header.component.heightMm - start;
  const rail = first.element.ownerDocument.createElement("div");
  rail.className = "mrp-header-rail";
  rail.style.top = pixels(start);
  rail.style.height = pixels(page.pageHeightMm - start);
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

/** Supply the page-height containing block that native sticky needs around an absolute plan component. */
export function freezeTableHeaders(page: PlanPage, elements: ReadonlyMap<number, HTMLElement>, contextHeight: number, inset: number): Array<() => void> {
  const restore: Array<() => void> = [];
  for (const [index, element] of elements) {
    const component = page.components[index]!;
    if (!component.grid || component.table?.role !== "header" || component.style?.rotateDeg) continue;
    const prefix = leadingContext(page, index, contextHeight);
    const context = prefix.every(index => elements.has(index))
      ? prefix.map(index => ({ element: elements.get(index)!, component: page.components[index]! })) : [];
    restore.push(mountRail(page, { element, component }, context, inset));
  }
  return restore;
}
