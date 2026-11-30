/** Check exposed target area as well as geometry because frozen panes can cover mounted cells. */
export function previewTargetVisible(target: HTMLElement, viewport: HTMLElement | null | undefined): boolean {
  const doc = target.ownerDocument;
  if (!viewport || typeof doc.elementFromPoint !== "function") return true;
  const { clientWidth, clientHeight } = doc.documentElement;
  // DOM-only hosts can expose hit-test methods while providing no screen geometry at all.
  if (clientWidth === 0 && clientHeight === 0) return true;
  const box = target.getBoundingClientRect(), frame = viewport.getBoundingClientRect();
  const left = Math.max(0, box.left, frame.left + viewport.clientLeft), top = Math.max(0, box.top, frame.top + viewport.clientTop);
  const right = Math.min(clientWidth, box.right, frame.left + viewport.clientLeft + viewport.clientWidth);
  const bottom = Math.min(clientHeight, box.bottom, frame.top + viewport.clientTop + viewport.clientHeight);
  if (right <= left || bottom <= top) return false;
  for (const y of pointSamples(top, bottom)) for (const x of pointSamples(left, right)) {
    if (target.contains(doc.elementFromPoint(x, y))) return true;
  }
  return false;
}

function pointSamples(start: number, end: number): [number, number, number] {
  const inset = Math.min(3, (end - start) / 4);
  return [(start + end) / 2, start + inset, end - inset];
}
