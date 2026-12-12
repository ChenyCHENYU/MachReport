import type { OutputDiagnostic, OutputDiagnosticOptions } from "../output/capabilities";
import { notifyOutputDiagnostic } from "../output/diagnostic-notification";
import { assertOutputActive, waitForOutput } from "../output/progress";
import type { PlanPage, PlanComponent } from "../schema/render-plan";
import { isImageBackedComponent } from "../schema/render-plan";

export type CanvasImageLoader = (source: string, signal?: AbortSignal) => Promise<CanvasImageSource>;

/** Browser-only decoder. Remote URLs require an explicit, CORS-aware imageLoader adapter. */
export const loadCanvasImage: CanvasImageLoader = (source, signal) => {
  assertOutputActive(signal);
  if (!/^data:image\/(?:png|jpe?g|webp|gif|svg\+xml)[;,]/i.test(source)) {
    return Promise.reject(new TypeError("Canvas imageData must be an image data URL; provide imageLoader for other sources."));
  }
  return new Promise((resolve, reject) => {
    const image = new Image();
    const cleanup = () => {
      image.onload = null;
      image.onerror = null;
      signal?.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      image.src = "";
      reject(signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    };
    image.onload = () => { cleanup(); resolve(image); };
    image.onerror = () => { cleanup(); reject(new Error("Image could not be decoded for Canvas output.")); };
    signal?.addEventListener("abort", abort, { once: true });
    image.src = source;
  });
};

export function* pageImageComponents(page: PlanPage): Generator<{ component: PlanComponent; componentIndex: number; componentPath: number[] }> {
  function* visit(component: PlanComponent, componentIndex: number, path: number[], ancestors: Set<PlanComponent>): Generator<{ component: PlanComponent; componentIndex: number; componentPath: number[] }> {
    if (ancestors.has(component)) throw new TypeError("Cyclic grid children cannot be rendered.");
    if (isImageBackedComponent(component)) yield { component, componentIndex, componentPath: path };
    const next = new Set(ancestors).add(component);
    for (const [ri, row] of (component.grid?.cells ?? []).entries()) for (const [ci, cell] of row.entries()) for (const [ki, child] of (cell?.children ?? []).entries()) yield* visit(child, componentIndex, [...path, ri, ci, ki], next);
  }
  for (const [index, component] of page.components.entries()) yield* visit(component, index, [], new Set());
}
/** Page-scoped cache bounds decoded image residency to the page currently being drawn. */
export async function imagesForOutput(
  page: PlanPage,
  pageIndex: number,
  options: OutputDiagnosticOptions & { imageLoader?: CanvasImageLoader },
  diagnostics: OutputDiagnostic[]
): Promise<Map<string, CanvasImageSource>> {
  const { signal, imageLoader = loadCanvasImage } = options;
  const images = new Map<string, CanvasImageSource>();
  for (const { component, componentIndex, componentPath } of pageImageComponents(page)) {
    assertOutputActive(signal);
    const source = component.imageData!;
    if (images.has(source)) continue;
    try {
      images.set(source, await waitForOutput(imageLoader(source, signal), signal));
    } catch (error) {
      assertOutputActive(signal);
      const entry: OutputDiagnostic = {
        code: "image-decode-failed", severity: "warning", format: "canvas", pageIndex, componentIndex, componentPath,
        kind: component.kind, nid: component.nid,
        message: "Image decoding failed; raster output was cancelled instead of omitting the image."
      };
      diagnostics.push(entry);
      notifyOutputDiagnostic(entry, options);
      throw error;
    }
  }
  assertOutputActive(signal);
  return images;
}

export function drawCanvasImage(ctx: CanvasRenderingContext2D, image: CanvasImageSource, x: number, y: number, width: number, height: number): void {
  const size = image as { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number };
  const sourceWidth = size.naturalWidth ?? size.width ?? width;
  const sourceHeight = size.naturalHeight ?? size.height ?? height;
  if (sourceWidth <= 0 || sourceHeight <= 0) throw new RangeError("Decoded Canvas image dimensions must be positive.");
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  const w = sourceWidth * scale;
  const h = sourceHeight * scale;
  ctx.drawImage(image, x + (width - w) / 2, y + (height - h) / 2, w, h);
}
