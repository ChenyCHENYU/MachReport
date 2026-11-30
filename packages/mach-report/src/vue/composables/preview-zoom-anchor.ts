export type ZoomPointer = Pick<WheelEvent, "clientX" | "clientY">;
interface AxisAnchor { position: number; offset: number }
export interface PreviewZoomAnchor { scale: number; x: AxisAnchor | null; y: AxisAnchor | null; scrollTop: number }

function movePastFrozenPanes(viewport: HTMLElement, x: number, y: number, right: number, bottom: number): [number, number] {
  const hit = (x: number, y: number) => viewport.ownerDocument.elementFromPoint?.(x, y);
  const header = hit(x, y)?.closest(".mrp-header-sticky,.mrp-cell-header-frozen");
  if (header) {
    const end = header.getBoundingClientRect().bottom;
    if (end < bottom) y = (end + bottom) / 2;
  }
  const cell = hit(x, y)?.closest("td.mrp-cell-column-frozen");
  if (cell?.parentElement) {
    const edge = Array.from(cell.parentElement.querySelectorAll(".mrp-cell-column-frozen")).reduce(
      (max, item) => Math.max(max, item.getBoundingClientRect().right), x);
    if (edge < right) x = (edge + right) / 2;
  }
  return [x, y];
}

export function capturePreviewZoomAnchor(viewport: HTMLElement, content: HTMLElement, pointer?: ZoomPointer): PreviewZoomAnchor | undefined {
  const { clientWidth: width, clientHeight: height, scrollLeft, scrollTop } = viewport;
  if (!width || !height || (!pointer && !scrollTop && !scrollLeft)) return;
  const frame = viewport.getBoundingClientRect(), paper = content.getBoundingClientRect();
  const scale = paper.width / parseFloat(content.style.width);
  if (!Number.isFinite(scale) || scale <= 0) return;
  const left = frame.left + viewport.clientLeft, top = frame.top + viewport.clientTop;
  const right = left + width, bottom = top + height;
  const sampleX = Math.min(right - 1, Math.max(left, pointer?.clientX ?? left + width / 2));
  const sampleY = Math.min(bottom - 1, Math.max(top, pointer?.clientY ?? top + height / 2));
  const [x, y] = movePastFrozenPanes(viewport, sampleX, sampleY, right, bottom);
  return {
    scale, scrollTop,
    x: pointer || scrollLeft ? { position: (x - paper.left) / scale, offset: x - left } : null,
    y: pointer || scrollTop ? { position: (y - paper.top) / scale, offset: y - top } : null
  };
}

export function restorePreviewZoomAnchor(viewport: HTMLElement, content: HTMLElement, anchor: PreviewZoomAnchor, scale: number): void {
  const frame = viewport.getBoundingClientRect(), paper = content.getBoundingClientRect();
  const left = frame.left + viewport.clientLeft, top = frame.top + viewport.clientTop;
  viewport.scrollLeft = anchor.x ? viewport.scrollLeft + paper.left - left + anchor.x.position * scale - anchor.x.offset : 0;
  viewport.scrollTop = anchor.y ? viewport.scrollTop + paper.top - top + anchor.y.position * scale - anchor.y.offset : 0;
}
