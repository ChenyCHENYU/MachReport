import { resolveGridCellStyle } from "./cell-style";
import { dataBarBox } from "./data-bar";
import { drawTextBlock } from "./canvas-text";
import { drawCanvasRichText } from "./canvas-rich-text";
import { createOutputScheduler, outputCheckpoint } from "../output/progress";
import type { PlanComponent, PlanPage, PlanGrid, RenderPlan } from "../schema/render-plan";
import { isImageBackedComponent, isRichText } from "../schema/render-plan";
import { OutputFidelityError, collectOutputDiagnostics, type OutputDiagnostic, type OutputDiagnosticOptions } from "../output/capabilities";
import { notifyOutputDiagnostic } from "../output/diagnostic-notification";
import { resolvePlanAssets, type AssetRenderOptions } from "../output/assets";
import { outputPageRange } from "../output/page-range";
import { drawCanvasImage, loadCanvasImage, loadPageImages, pageImageComponents, throwIfAborted, type CanvasImageLoader } from "./canvas-images";
import { resolveGridLayout, type GridLayout } from "./grid-geometry";
import { resolveGridStrokes, type GridStroke } from "./grid-strokes";
import { wrapText, type TextMeasurer } from "../layout/textwrap";
import { heuristicMeasurer } from "../layout/textwrap";
import { ptToPx } from "../units";
import {
  DEFAULT_FONT_FAMILY,
  DEFAULT_TEXT_COLOR
} from "../defaults";
import {
  resolveBoxBorders,
  resolveFontSize,
  resolveLineHeight,
  resolveStroke,
  resolveTextColor
} from "./style";
import { createPageWindowIndex } from "./page-window-index";
import type { PageWindow } from "./window";

export interface CanvasRenderOptions extends OutputDiagnosticOptions {
  /** 设备像素比，默认取运行环境 devicePixelRatio */
  dpr?: number;
  dpi?: number;
  /** Per-page bitmap allocation guard; default 64 million pixels (about 256 MB RGBA). */
  maxCanvasPixels?: number;
  /** 文本默认字体族 */
  fontFamily?: string;
  /** 文本测量器（默认启发式） */
  measurer?: TextMeasurer;
  /** 只渲染页区间（闭区间索引；缺省全渲染——仅小报表使用，大报表请用 createCanvasPager） */
  start?: number;
  end?: number;
}

interface Ctx2D {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

const PX_PER_MM_BASE = 96 / 25.4;

export function measurePageSizePx(
  page: Pick<PlanPage, "pageWidthMm" | "pageHeightMm">,
  dpi = 96
): { widthPx: number; heightPx: number } {
  const pxPerMm = (dpi / 96) * PX_PER_MM_BASE;
  return {
    widthPx: Math.max(1, Math.round(page.pageWidthMm * pxPerMm)),
    heightPx: Math.max(1, Math.round(page.pageHeightMm * pxPerMm))
  };
}

function canvasPixelSize(page: PlanPage, dpr: number, dpi: number, maximum = 64_000_000): { width: number; height: number } {
  if (!Number.isFinite(dpr) || dpr <= 0 || !Number.isFinite(dpi) || dpi <= 0) throw new RangeError("Canvas dpr and dpi must be positive finite numbers.");
  if (!Number.isFinite(maximum) || maximum <= 0) throw new RangeError("maxCanvasPixels must be positive and finite.");
  const size = measurePageSizePx(page, dpi);
  const width = Math.round(size.widthPx * dpr);
  const height = Math.round(size.heightPx * dpr);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width * height > maximum) throw new RangeError("Canvas page exceeds maxCanvasPixels; reduce resolution or split the report.");
  return { width, height };
}

function createPageCanvas(page: PlanPage, dpr: number, dpi: number, maximum?: number, owner: Document = document): Ctx2D {
  const canvas = owner.createElement("canvas");
  const { widthPx: w, heightPx: h } = measurePageSizePx(page, dpi);
  const pixels = canvasPixelSize(page, dpr, dpi, maximum);
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    canvas.width = 0; canvas.height = 0;
    throw new Error("当前环境不支持 Canvas 2D（测试需真浏览器，见 e2e/canvas.spec.ts）");
  }
  ctx.scale(dpr, dpr);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  return { canvas, ctx };
}

/** pt→px 换算（与 DOM 后端 units.ptToPx 同一真相源），供单测直接断言 */
export function planFontSizePx(
  style: { fontSizePx?: number; fontSize?: number } | undefined,
  dpi = 96
): number {
  return resolveFontSize(style, dpi).fontSizePx;
}

function drawGridStroke(ctx: CanvasRenderingContext2D, edge: GridStroke, x: number, y: number, pxPerMm: number, dpi: number): void {
  ctx.strokeStyle = edge.color;
  ctx.lineWidth = ptToPx(edge.widthPt, dpi);
  ctx.beginPath();
  if (edge.kind === "v") {
    ctx.moveTo(x + edge.pos * pxPerMm, y + edge.from * pxPerMm);
    ctx.lineTo(x + edge.pos * pxPerMm, y + edge.to * pxPerMm);
  } else {
    ctx.moveTo(x + edge.from * pxPerMm, y + edge.pos * pxPerMm);
    ctx.lineTo(x + edge.to * pxPerMm, y + edge.pos * pxPerMm);
  }
  ctx.stroke();
}

function drawGridBackground(ctx: CanvasRenderingContext2D, box: GridLayout["cells"][number], comp: PlanComponent, x: number, y: number, pxPerMm: number): void {
  const background = box.cell.style?.backgroundColor ?? comp.style?.backgroundColor;
  if (!background) return;
  ctx.fillStyle = background;
  ctx.fillRect(x + box.xMm * pxPerMm, y + box.yMm * pxPerMm, box.widthMm * pxPerMm, box.heightMm * pxPerMm);
}

function drawRectangleBorder(
  ctx: CanvasRenderingContext2D,
  borders: ReturnType<typeof resolveBoxBorders>,
  x: number, y: number, w: number, h: number
): void {
  ctx.beginPath();
  if (borders.top) { ctx.moveTo(x, y); ctx.lineTo(x + w, y); }
  if (borders.right) { ctx.moveTo(x + w, y); ctx.lineTo(x + w, y + h); }
  if (borders.bottom) { ctx.moveTo(x + w, y + h); ctx.lineTo(x, y + h); }
  if (borders.left) { ctx.moveTo(x, y + h); ctx.lineTo(x, y); }
  ctx.stroke();
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  grid: PlanGrid,
  comp: PlanComponent,
  x: number, y: number, w: number, h: number,
  pxPerMm: number, dpi: number,
  fontFamily: string,
  measurer: TextMeasurer,
  images?: Map<string, CanvasImageSource>
): void {
  const layout = resolveGridLayout(grid, w / pxPerMm, h / pxPerMm);
  for (const box of layout.cells) drawGridBackground(ctx, box, comp, x, y, pxPerMm);
  for (const edge of resolveGridStrokes(layout, comp)) drawGridStroke(ctx, edge, x, y, pxPerMm, dpi);
  for (const box of layout.cells) drawCanvasGridCell(ctx, box, comp, x, y, pxPerMm, dpi, fontFamily, measurer, images);
}
/** Draw cell text and leave its clip active for nested components. */
function beginCanvasGridCell(ctx: CanvasRenderingContext2D, box: GridLayout["cells"][number], comp: PlanComponent, x: number, y: number, pxPerMm: number, dpi: number, fontFamily: string, measurer: TextMeasurer) {
  const paddingMm = comp.grid?.paddingMm ?? 0.5;
  const style = resolveGridCellStyle(comp.style, box.cell), font = resolveFontSize(style, dpi);
  const indentMm = box.cell.indentMm ?? 0;
  const contentWidthMm = Math.max(0, box.widthMm - 2 * paddingMm - indentMm);
  const lines = wrapText(box.cell.text ?? "", contentWidthMm, { fontSizePt: font.fontSizePt, bold: style.bold, italic: style.italic, fontFamily: style.fontFamily ?? fontFamily, letterSpacingPt: style.letterSpacing }, measurer).join("\n");
  const childBox = { x: x + (box.xMm + paddingMm + indentMm) * pxPerMm, y: y + (box.yMm + paddingMm) * pxPerMm, width: contentWidthMm * pxPerMm, height: Math.max(0, box.heightMm - 2 * paddingMm) * pxPerMm };
  ctx.save(); ctx.beginPath(); ctx.rect(childBox.x, childBox.y, childBox.width, childBox.height); ctx.clip();
  if (box.cell.richParagraphs?.length) drawCanvasRichText(ctx, { ...comp, kind: "text", richParagraphs: box.cell.richParagraphs, style: { verticalAlign: "middle", ...style } }, childBox, dpi, fontFamily);
  else drawTextBlock(ctx, {
    text: lines, fontSizePx: font.fontSizePx,
    bold: style.bold ?? false, italic: style.italic, underline: style.underline,
    color: resolveTextColor(style, DEFAULT_TEXT_COLOR),
    align: style.align ?? "left", lineHeight: resolveLineHeight(style), letterSpacingPx: ptToPx(style.letterSpacing ?? 0, dpi)
  }, childBox.x, childBox.y, childBox.width, childBox.height, style.fontFamily ?? fontFamily, style.verticalAlign ?? "middle");
  return childBox;
}

function drawCanvasCellBar(ctx: CanvasRenderingContext2D, comp: PlanComponent, box: GridLayout["cells"][number], x: number, y: number, pxPerMm: number): void {
  const bar = dataBarBox(box.cell.dataBar, box.widthMm, box.heightMm, comp.grid?.paddingMm ?? 0.5);
  if (!bar) return;
  ctx.save(); ctx.globalAlpha *= .35; ctx.fillStyle = bar.color;
  ctx.fillRect(x + (box.xMm + bar.x) * pxPerMm, y + (box.yMm + bar.y) * pxPerMm, bar.width * pxPerMm, bar.height * pxPerMm);
  ctx.restore();
}

function drawCanvasGridCell(ctx: CanvasRenderingContext2D, box: GridLayout["cells"][number], comp: PlanComponent, x: number, y: number, pxPerMm: number, dpi: number, fontFamily: string, measurer: TextMeasurer, images?: Map<string, CanvasImageSource>): void {
  const childBox = beginCanvasGridCell(ctx, box, comp, x, y, pxPerMm, dpi, fontFamily, measurer);
  for (const child of box.cell.children ?? []) drawComponent(ctx, { ...child, leftMm: child.leftMm + childBox.x / pxPerMm, topMm: child.topMm + childBox.y / pxPerMm }, pxPerMm, dpi, fontFamily, measurer, images);
  ctx.restore();
  drawCanvasCellBar(ctx, comp, box, x, y, pxPerMm);
}

function drawTextComponent(
  ctx: CanvasRenderingContext2D,
  comp: PlanComponent,
  x: number, y: number, w: number, h: number,
  dpi: number, fontFamily: string, measurer: TextMeasurer
): void {
  const style = comp.style ?? {};
  const font = resolveFontSize(style, dpi);
  if (isRichText(comp)) { drawCanvasRichText(ctx, comp, { x, y, width: w, height: h }, dpi, fontFamily); return; }
  const text = comp.lines?.length ? comp.lines.join("\n") : wrapText(comp.text ?? "", comp.widthMm, { fontSizePt: font.fontSizePt, bold: style.bold, italic: style.italic, fontFamily: style.fontFamily ?? fontFamily, letterSpacingPt: style.letterSpacing }, measurer).join("\n");
  drawTextBlock(ctx, {
    text, fontSizePx: font.fontSizePx, bold: style.bold ?? false, italic: style.italic, underline: style.underline,
    color: resolveTextColor(style), align: style.align ?? "left", lineHeight: resolveLineHeight(style), letterSpacingPx: ptToPx(style.letterSpacing ?? 0, dpi)
  }, x, y, w, h, style.fontFamily ?? fontFamily, style.verticalAlign);
}

function drawComponent(
  ctx: CanvasRenderingContext2D,
  comp: PlanComponent,
  pxPerMm: number,
  dpi: number,
  fontFamily: string,
  measurer: TextMeasurer,
  images?: Map<string, CanvasImageSource>
): void {
  const x = comp.leftMm * pxPerMm;
  const y = comp.topMm * pxPerMm;
  const w = comp.widthMm * pxPerMm;
  const h = comp.heightMm * pxPerMm;
  const s = comp.style ?? {};

  if (isImageBackedComponent(comp)) {
    const image = images?.get(comp.imageData!);
    if (image) drawCanvasImage(ctx, image, x, y, w, h);
    else drawMissingComponent(ctx, comp, x, y, w, h);
    return;
  }

  if (comp.grid) {
    drawGrid(ctx, comp.grid, comp, x, y, w, h, pxPerMm, dpi, fontFamily, measurer, images);
    return;
  }
  switch (comp.kind) {
    case "text": {
      drawTextComponent(ctx, comp, x, y, w, h, dpi, fontFamily, measurer);
      break;
    }
    case "rect": {
      const stroke = resolveStroke(s);
      const borders = resolveBoxBorders(s);
      if (s.backgroundColor) {
        ctx.fillStyle = s.backgroundColor;
        ctx.fillRect(x, y, w, h);
      }
      if (borders.inner) {
        ctx.strokeStyle = stroke.color;
        ctx.lineWidth = ptToPx(stroke.widthPt, dpi);
        drawRectangleBorder(ctx, borders, x, y, w, h);
      }
      break;
    }
    case "line": {
      const stroke = resolveStroke({ ...s, borderColor: s.lineColor ?? s.borderColor });
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = ptToPx(stroke.widthPt, dpi);
      ctx.beginPath();
      const startY = comp.lineDirection === "up" ? y + h : comp.lineDirection === "down" ? y : y + h / 2;
      const endY = comp.lineDirection === "up" ? y : comp.lineDirection === "down" ? y + h : y + h / 2;
      ctx.moveTo(x, startY);
      ctx.lineTo(x + w, endY);
      ctx.stroke();
      break;
    }
    case "ellipse": {
      const stroke = resolveStroke(s);
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = ptToPx(stroke.widthPt, dpi);
      if (s.backgroundColor) {
        ctx.fillStyle = s.backgroundColor;
        ctx.beginPath();
        ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    default:
      drawMissingComponent(ctx, comp, x, y, w, h);
      break;
  }
}

interface CanvasPaint {
  ctx: CanvasRenderingContext2D;
  dpi: number;
  pxPerMm: number;
  fontFamily: string;
  measurer: TextMeasurer;
  images: Map<string, CanvasImageSource>;
}
const PAINT_CHECK_INTERVAL = 64;

function densePaint(components: readonly PlanComponent[], budget = { units: 2048 }): boolean {
  for (const component of components) {
    if (--budget.units <= 0) return true;
    for (const row of component.grid?.cells ?? []) {
      budget.units -= row.length;
      if (budget.units <= 0) return true;
      for (const cell of row) if (cell?.children && densePaint(cell.children, budget)) return true;
    }
  }
  return false;
}

function* paintGridCell(paint: CanvasPaint, comp: PlanComponent, box: GridLayout["cells"][number], x: number, y: number): Generator<number> {
  const { ctx, pxPerMm, dpi, fontFamily, measurer } = paint;
  const origin = beginCanvasGridCell(ctx, box, comp, x, y, pxPerMm, dpi, fontFamily, measurer);
  try {
    for (const child of box.cell.children ?? []) {
      yield* paintComponent(paint, { ...child, leftMm: child.leftMm + origin.x / pxPerMm, topMm: child.topMm + origin.y / pxPerMm });
    }
  } finally { ctx.restore(); }
  drawCanvasCellBar(ctx, comp, box, x, y, pxPerMm);
}

function* paintComponent(paint: CanvasPaint, comp: PlanComponent): Generator<number> {
  const { ctx, dpi, pxPerMm, fontFamily, measurer, images } = paint;
  if (!comp.grid || isImageBackedComponent(comp)) {
    drawComponent(ctx, comp, pxPerMm, dpi, fontFamily, measurer, images);
    yield 1;
    return;
  }
  const x = comp.leftMm * pxPerMm, y = comp.topMm * pxPerMm;
  const layout = resolveGridLayout(comp.grid, (comp.widthMm * pxPerMm) / pxPerMm, (comp.heightMm * pxPerMm) / pxPerMm);
  let units = 0;
  for (const box of layout.cells) {
    drawGridBackground(ctx, box, comp, x, y, pxPerMm);
    // Many grids have no fill. Check elapsed time without charging a paint for an empty background.
    if (++units === PAINT_CHECK_INTERVAL) { yield 0; units = 0; }
  }
  units = 0;
  for (const edge of resolveGridStrokes(layout, comp)) {
    drawGridStroke(ctx, edge, x, y, pxPerMm, dpi);
    if (++units === PAINT_CHECK_INTERVAL) { yield units; units = 0; }
  }
  for (const box of layout.cells) {
    if (box.cell.children?.length) yield* paintGridCell(paint, comp, box, x, y);
    else drawCanvasGridCell(ctx, box, comp, x, y, pxPerMm, dpi, fontFamily, measurer, images);
    if (++units === PAINT_CHECK_INTERVAL) { yield units; units = 0; }
  }
  if (units) yield units;
}

async function paintDensePage(paint: CanvasPaint, page: PlanPage, options: OutputDiagnosticOptions): Promise<void> {
  const checkpoint = createOutputScheduler(options);
  for (const component of page.components) {
    for (const units of paintComponent(paint, component)) {
      const wait = checkpoint(units);
      if (wait) await wait;
    }
  }
}

function drawMissingComponent(ctx: CanvasRenderingContext2D, comp: PlanComponent, x: number, y: number, width: number, height: number): void {
  ctx.save();
  ctx.strokeStyle = "#94a3b8";
  ctx.strokeRect(x, y, width, height);
  ctx.fillStyle = "#64748b";
  ctx.font = "12px sans-serif";
  ctx.fillText(comp.fallbackText ?? `[${comp.kind}]`, x + 3, y + 14);
  ctx.restore();
}

function subpixelGrid(comp: PlanComponent, bitmapPxPerMm: number): boolean {
  if (!comp.grid) return false;
  const cells = comp.grid.cells;
  const columns = comp.grid.colWidthsMm?.length ?? cells.reduce((width, row) => Math.max(width, row.length), 0);
  return cells.length * columns > 4096 && (comp.heightMm * bitmapPxPerMm < cells.length || comp.widthMm * bitmapPxPerMm < columns);
}

function drawThumbnailBackgrounds(ctx: CanvasRenderingContext2D, comp: PlanComponent, layout: GridLayout, dpr: number): void {
  const base = comp.style?.backgroundColor, scale = dpr * PX_PER_MM_BASE;
  if (base) {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, comp.widthMm * PX_PER_MM_BASE, comp.heightMm * PX_PER_MM_BASE);
  }
  for (const box of layout.cells) {
    const color = box.cell.style?.backgroundColor;
    if (!color || color === base) continue;
    const x = Math.round(box.xMm * scale), y = Math.round(box.yMm * scale);
    const right = Math.round((box.xMm + box.widthMm) * scale), bottom = Math.round((box.yMm + box.heightMm) * scale);
    if (right === x || bottom === y) continue;
    ctx.fillStyle = color;
    ctx.fillRect(x / dpr, y / dpr, (right - x) / dpr, (bottom - y) / dpr);
  }
}

function drawThumbnailGrid(ctx: CanvasRenderingContext2D, comp: PlanComponent, dpr: number): void {
  const layout = resolveGridLayout(comp.grid!, comp.widthMm, comp.heightMm);
  const x = comp.leftMm * PX_PER_MM_BASE, y = comp.topMm * PX_PER_MM_BASE;
  ctx.save();
  ctx.translate(x, y);
  drawThumbnailBackgrounds(ctx, comp, layout, dpr);
  const borders = resolveBoxBorders(comp.style);
  if (borders.inner) {
    const stroke = resolveStroke(comp.style);
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = Math.max(ptToPx(stroke.widthPt, 96), 0.25 / dpr);
    ctx.beginPath();
    for (const edge of layout.edges) {
      const points = edge.kind === "h" ? [edge.from, edge.pos, edge.to, edge.pos] : [edge.pos, edge.from, edge.pos, edge.to];
      ctx.moveTo(points[0]! * PX_PER_MM_BASE, points[1]! * PX_PER_MM_BASE);
      ctx.lineTo(points[2]! * PX_PER_MM_BASE, points[3]! * PX_PER_MM_BASE);
    }
    ctx.stroke();
    drawRectangleBorder(ctx, borders, 0, 0, comp.widthMm * PX_PER_MM_BASE, comp.heightMm * PX_PER_MM_BASE);
  }
  ctx.restore();
}

/** Sidebar-only raster. Subpixel grids show the sheet structure and visible color bands. */
export function renderPageThumbnail(page: PlanPage, owner: Document): HTMLCanvasElement {
  const dpr = Math.min(0.2, 116 / Math.max(1, page.pageWidthMm * PX_PER_MM_BASE));
  const { canvas, ctx } = createPageCanvas(page, dpr, 96, undefined, owner);
  for (const component of page.components) {
    if (subpixelGrid(component, dpr * PX_PER_MM_BASE)) drawThumbnailGrid(ctx, component, dpr);
    else drawComponent(ctx, component, PX_PER_MM_BASE, 96, DEFAULT_FONT_FAMILY, heuristicMeasurer);
  }
  return canvas;
}

export interface CanvasRenderResult {
  canvases: HTMLCanvasElement[];
  diagnostics: OutputDiagnostic[];
}

export interface AsyncCanvasRenderOptions extends CanvasRenderOptions, AssetRenderOptions {
  /** Optional image decoder for CORS-aware URLs or custom assets. Browser default supports image data URLs. */
  imageLoader?: CanvasImageLoader;
}

export interface ImageRenderOptions extends AsyncCanvasRenderOptions {
  /** 图片格式（默认 png；jpeg 体积更小但无透明） */
  format?: "png" | "jpeg";
  /** jpeg 质量 0-1（默认 0.92，仅 jpeg 生效） */
  quality?: number;
}

export interface ImageRenderResult {
  blobs: Blob[];
  diagnostics: OutputDiagnostic[];
}

/**
 * RenderPlan → 每页一张图片 Blob（浏览器环境）：
 * 复用位图渲染管线（区间/dpr/字体/测量器均可配），再 toBlob 编码。
 * 大报表建议配合 start/end 分批导出，避免一次性占用过多内存。
 */
export async function renderPlanToImages(
  plan: RenderPlan,
  options: ImageRenderOptions = {}
): Promise<ImageRenderResult> {
  if (typeof document === "undefined") {
    throw new Error("renderPlanToImages 需要浏览器环境（SSR/Node 请在客户端钩子中调用）");
  }
  const { format = "png", quality = 0.92, ...canvasOptions } = options;
  if (format !== "png" && format !== "jpeg") throw new TypeError("Image format must be png or jpeg.");
  if (!Number.isFinite(quality) || quality < 0 || quality > 1) throw new RangeError("Image quality must be between 0 and 1.");
  throwIfAborted(options.signal);
  const range = outputPageRange(plan.pages.length, options);
  const prepared = await resolvePlanAssets(plan, { ...options, format: "canvas" });
  plan = prepared.plan;
  const diagnostics = collectOutputDiagnostics(plan, "canvas", options, prepared, range).entries;
  const mime = format === "jpeg" ? "image/jpeg" : "image/png";
  const blobs: Blob[] = [];
  for (let index = range.start; index <= range.end; index++) {
    throwIfAborted(options.signal);
    const canvas = await drawAsyncPage(plan.pages[index]!, index, canvasOptions, diagnostics);
    try { blobs.push(await encodeCanvas(canvas, mime, quality, options.signal)); }
    finally { canvas.width = 0; canvas.height = 0; }
    await outputCheckpoint(options, blobs.length, range.end - range.start + 1);
  }
  throwIfAborted(options.signal);
  return { blobs, diagnostics };
}

function encodeCanvas(canvas: HTMLCanvasElement, mime: string, quality: number, signal?: AbortSignal): Promise<Blob> {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });
    try {
      canvas.toBlob((blob) => {
        signal?.removeEventListener("abort", abort);
        if (blob) resolve(blob);
        else reject(new Error("Canvas encoding failed; no empty image was emitted."));
      }, mime, quality);
    } catch (error) { signal?.removeEventListener("abort", abort); reject(error); }
  });
}

/**
 * RenderPlan → Canvas 位图页（顶点原点坐标系，与 DOM/PDF 一致）。
 *
 * ⚠️ 内存模型：A4 @dpr2 ≈ 14MB/页，全量渲染 100 页 ≈ 1.4GB。
 * 大报表必须使用 createCanvasPager（窗口化 + 画布池 + 分帧渲染），
 * 本函数适合页数少或已指定 start/end 区间的场景。
 */
export function renderPlanToCanvas(
  plan: RenderPlan,
  options: CanvasRenderOptions = {}
): CanvasRenderResult {
  throwIfAborted(options.signal);
  if (typeof document === "undefined") {
    throw new Error("renderPlanToCanvas 需要浏览器环境（SSR 请在客户端钩子中调用）");
  }
  const dpr = options.dpr ?? (typeof devicePixelRatio === "number" ? devicePixelRatio : 1);
  const dpi = options.dpi ?? 96;
  const pxPerMm = (dpi / 96) * PX_PER_MM_BASE;
  const fontFamily = options.fontFamily ?? DEFAULT_FONT_FAMILY;
  const measurer = options.measurer ?? heuristicMeasurer;
  const range = outputPageRange(plan.pages.length, options);
  const canvases: HTMLCanvasElement[] = [];
  const diagnostics = collectOutputDiagnostics(plan, "canvas", options, undefined, range).entries;
  // This synchronous API cannot decode images. Diagnose the selected page window
  // before allocating any bitmap, including when generic preflight supports images.
  const imageDiagnostics = syncImageDiagnostics(plan, range.start, range.end);
  for (const entry of imageDiagnostics) { notifyOutputDiagnostic(entry, options); diagnostics.push(entry); }
  if (options.fidelity === "strict" && imageDiagnostics.length) throw new OutputFidelityError(diagnostics);
  for (let i = range.start; i <= range.end; i++) {
    throwIfAborted(options.signal);
    const page = plan.pages[i]!;
    const { canvas, ctx } = createPageCanvas(page, dpr, dpi, options.maxCanvasPixels);
    for (const comp of page.components) {
      drawComponent(ctx, comp, pxPerMm, dpi, fontFamily, measurer);
    }
    canvases.push(canvas);
  }
  return { canvases, diagnostics };
}

function syncImageDiagnostics(plan: RenderPlan, start: number, end: number): OutputDiagnostic[] {
  if (end < start) return [];
  return plan.pages.slice(start, end + 1).flatMap((page, offset) => [...pageImageComponents(page)].map(({ component: comp, componentIndex, componentPath }) => ({
    code: "async-image-required", severity: "warning", format: "canvas", pageIndex: start + offset, componentIndex, componentPath, kind: comp.kind, nid: comp.nid,
    message: "Use renderPlanToCanvasAsync or renderPlanToImages to decode and include images."
  })));
}

/** Browser async raster output: waits for every image and preserves component paint order. */
export async function renderPlanToCanvasAsync(plan: RenderPlan, options: AsyncCanvasRenderOptions = {}): Promise<CanvasRenderResult> {
  if (typeof document === "undefined") throw new Error("renderPlanToCanvasAsync 需要浏览器环境（Node 请使用 PDF 或 XLSX 输出）");
  throwIfAborted(options.signal);
  const range = outputPageRange(plan.pages.length, options);
  const prepared = await resolvePlanAssets(plan, { ...options, format: "canvas" });
  plan = prepared.plan;
  const diagnostics = collectOutputDiagnostics(plan, "canvas", options, prepared, range).entries;
  const canvases: HTMLCanvasElement[] = [];
  try {
    for (let index = range.start; index <= range.end; index++) {
      canvases.push(await drawAsyncPage(plan.pages[index]!, index, options, diagnostics));
    }
    throwIfAborted(options.signal);
    return { canvases, diagnostics };
  } catch (error) {
    for (const canvas of canvases) { canvas.width = 0; canvas.height = 0; }
    throw error;
  }
}

async function drawAsyncPage(page: PlanPage, pageIndex: number, options: AsyncCanvasRenderOptions, diagnostics: OutputDiagnostic[]): Promise<HTMLCanvasElement> {
  const dpr = options.dpr ?? (typeof devicePixelRatio === "number" ? devicePixelRatio : 1);
  const dpi = options.dpi ?? 96;
  const fontFamily = options.fontFamily ?? DEFAULT_FONT_FAMILY;
  const images = await imagesForOutput(page, pageIndex, options, diagnostics);
  throwIfAborted(options.signal);
  const { canvas, ctx } = createPageCanvas(page, dpr, dpi, options.maxCanvasPixels);
  const pxPerMm = dpi / 25.4, measurer = options.measurer ?? heuristicMeasurer;
  try {
    if (densePaint(page.components)) await paintDensePage({ ctx, dpi, pxPerMm, fontFamily, measurer, images }, page, options);
    else for (const comp of page.components) drawComponent(ctx, comp, pxPerMm, dpi, fontFamily, measurer, images);
    throwIfAborted(options.signal);
    return canvas;
  } catch (error) {
    canvas.width = 0; canvas.height = 0;
    throw error;
  }
}

async function imagesForOutput(page: PlanPage, pageIndex: number, options: AsyncCanvasRenderOptions, diagnostics: OutputDiagnostic[]): Promise<Map<string, CanvasImageSource>> {
  const loader = options.imageLoader ?? loadCanvasImage;
  return loadPageImages(page, async (source, signal) => {
    try { return await loader(source, signal); }
    catch (error) {
      if (signal?.aborted) throw error;
      const found = [...pageImageComponents(page)].find(({ component }) => component.imageData === source)!;
      const { component: comp, componentIndex, componentPath } = found;
      const entry: OutputDiagnostic = { code: "image-decode-failed", severity: "warning", format: "canvas", pageIndex, componentIndex, componentPath, kind: comp.kind, nid: comp.nid, message: "Image decoding failed; raster output was cancelled instead of omitting the image." };
      diagnostics.push(entry);
      notifyOutputDiagnostic(entry, options);
      throw error;
    }
  }, options.signal);
}

export interface CanvasPagerOptions extends AsyncCanvasRenderOptions {
  /** 预渲染页数缓冲（窗口两侧各加 N 页），默认 1 */
  overscan?: number;
  /** 页间距 px，默认 18 */
  gapPx?: number;
  /** 每帧渲染页数上限（分帧，防长任务），默认 1 */
  pagesPerFrame?: number;
}

export interface CanvasPager {
  /** 挂载到滚动容器（viewport，overflow:auto），接管其内容 */
  attach(viewport: HTMLElement): void;
  destroy(): void;
  /** 当前实际渲染的页区间 */
  window(): { start: number; end: number };
}

/**
 * Canvas 虚拟化分页器（大报表专用）：
 * - 视口窗口化：只绘制窗口内页，滚动复用页几何索引
 * - 画布池：保留可见页的画布，离开窗口的槽位优先复用
 * - 分帧：每帧最多 pagesPerFrame 页，滚动期间不产生长任务
 *
 * 内存从 O(总页数) 降到 O(窗口+2×overscan)。
 */
export function createCanvasPager(
  plan: RenderPlan,
  options: CanvasPagerOptions = {}
): CanvasPager {
  const dpr = options.dpr ?? (typeof devicePixelRatio === "number" ? devicePixelRatio : 1);
  const dpi = options.dpi ?? 96;
  const pxPerMm = (dpi / 96) * PX_PER_MM_BASE;
  const fontFamily = options.fontFamily ?? DEFAULT_FONT_FAMILY;
  const measurer = options.measurer ?? heuristicMeasurer;
  const overscan = options.overscan ?? 1;
  const gapPx = Number.isFinite(options.gapPx) ? Math.max(0, options.gapPx!) : 18;
  const pagesPerFrame = Number.isFinite(options.pagesPerFrame) ? Math.max(1, Math.floor(options.pagesPerFrame!)) : 1;
  const range = outputPageRange(plan.pages.length, options);
  const sizes = range.end < range.start ? [] : plan.pages.slice(range.start, range.end + 1).map(page => measurePageSizePx(page, dpi));
  const geometry = createPageWindowIndex(sizes.map(size => size.heightPx), gapPx);
  const maxPageWidthPx = sizes.reduce((width, size) => Math.max(width, size.widthPx), 1);
  const windowState = { start: range.start, end: range.start - 1 };

  let viewport: HTMLElement | null = null;
  let contentEl: HTMLElement | null = null;
  let topSpacer: HTMLElement | null = null;
  let bottomSpacer: HTMLElement | null = null;
  let slots = new Map<number, HTMLElement>();
  let paintFrame = 0;
  let scrollFrame = 0;
  let queued: number[] = [];
  let generation = 0;
  let imageController = new AbortController();

  function ensureLayout(): void {
    const vp = viewport!;
    vp.innerHTML = "";
    contentEl = document.createElement("div");
    contentEl.style.cssText = `width:${maxPageWidthPx}px;margin:0 auto;`;
    topSpacer = document.createElement("div");
    bottomSpacer = document.createElement("div");
    contentEl.append(topSpacer, bottomSpacer);
    vp.appendChild(contentEl);
  }

  async function drawPageInto(slot: HTMLElement, pageIndex: number): Promise<void> {
    const version = generation;
    const signal = imageController.signal;
    const prepared = await resolvePlanAssets(plan, { ...options, signal, format: "canvas", start: pageIndex, end: pageIndex });
    const page = prepared.plan.pages[pageIndex]!;
    const images = await imagesForOutput(page, pageIndex, { ...options, signal }, []);
    if (version !== generation || !viewport) return;
    const { widthPx: w, heightPx: h } = measurePageSizePx(page, dpi);
    // 画布池：槽位内已有 canvas 则复用（重设尺寸即清空位图，避免重复分配大块内存）
    let canvas = slot.firstElementChild as HTMLCanvasElement | null;
    if (!canvas || canvas.tagName !== "CANVAS") {
      canvas = document.createElement("canvas");
      slot.innerHTML = "";
      slot.appendChild(canvas);
    }
    const pixels = canvasPixelSize(page, dpr, dpi, options.maxCanvasPixels);
    canvas.width = pixels.width;
    canvas.height = pixels.height;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    for (const comp of page.components) {
      drawComponent(ctx, comp, pxPerMm, dpi, fontFamily, measurer, images);
    }
    canvas.dataset.canvasPage = String(pageIndex);
    canvas.hidden = false;
    slot.style.height = `${h}px`;
    slot.style.width = `${w}px`;
  }

  function makeSlot(): HTMLElement {
    const slot = document.createElement("div");
    slot.style.cssText = `margin:0 auto ${gapPx}px;box-shadow:0 2px 8px rgba(0,0,0,.35);background:#fff;`;
    return slot;
  }

  function releaseSlot(slot: HTMLElement): void {
    const canvas = slot.firstElementChild as HTMLCanvasElement | null;
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    slot.remove();
  }

  function applyWindow(win: PageWindow): void {
    generation++;
    if (!options.signal?.aborted) { imageController.abort(); imageController = new AbortController(); }
    windowState.start = win.start + range.start;
    windowState.end = win.end + range.start;
    topSpacer!.style.height = `${win.padTopPx}px`;
    bottomSpacer!.style.height = `${win.padBottomPx}px`;
    const reusable: HTMLElement[] = [], next = new Map<number, HTMLElement>();
    for (const [index, slot] of slots) if (index < windowState.start || index > windowState.end) reusable.push(slot);
    queued = [];
    let preceding = topSpacer!;
    for (let index = windowState.start; index <= windowState.end; index++) {
      const slot = slots.get(index) ?? reusable.pop() ?? makeSlot();
      const size = sizes[index - range.start]!;
      slot.style.height = `${size.heightPx}px`;
      slot.style.width = `${size.widthPx}px`;
      if (preceding.nextElementSibling !== slot) contentEl!.insertBefore(slot, preceding.nextElementSibling);
      next.set(index, slot);
      preceding = slot;
      const canvas = slot.firstElementChild as HTMLCanvasElement | null;
      if (canvas?.dataset.canvasPage !== String(index)) {
        if (canvas) { canvas.hidden = true; delete canvas.dataset.canvasPage; }
        queued.push(index);
      }
    }
    reusable.forEach(releaseSlot);
    slots = next;
    scheduleFrame();
  }

  function scheduleFrame(): void {
    if (paintFrame || queued.length === 0 || imageController.signal.aborted) return;
    paintFrame = requestAnimationFrame(() => {
      paintFrame = 0;
      let budget = pagesPerFrame;
      while (queued.length > 0 && budget-- > 0) {
        const pageIndex = queued.shift()!;
        const slot = slots.get(pageIndex);
        if (slot) void drawPageInto(slot, pageIndex).catch(() => { /* imagesForOutput reports decode failures; aborts are expected on detach. */ });
      }
      if (queued.length > 0) scheduleFrame();
    });
  }

  function onScroll(): void {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      if (!viewport) return;
      const win = geometry.window(viewport.clientHeight, viewport.scrollTop, overscan);
      if (win.start + range.start !== windowState.start || win.end + range.start !== windowState.end) applyWindow(win);
    });
  }

  let resizeObserver: ResizeObserver | null = null;

  function destroy(): void {
    generation++;
    imageController.abort();
    options.signal?.removeEventListener("abort", abortImages);
    if (paintFrame) cancelAnimationFrame(paintFrame);
    if (scrollFrame) cancelAnimationFrame(scrollFrame);
    paintFrame = scrollFrame = 0;
    resizeObserver?.disconnect();
    resizeObserver = null;
    viewport?.removeEventListener("scroll", onScroll);
    queued = [];
    slots.forEach(releaseSlot);
    slots.clear();
    contentEl?.remove();
    contentEl = topSpacer = bottomSpacer = viewport = null;
    windowState.start = range.start;
    windowState.end = range.start - 1;
  }

  return {
    attach(vp: HTMLElement) {
      if (typeof document === "undefined") {
        throw new Error("createCanvasPager 需要浏览器环境（SSR 请在客户端钩子中调用 attach）");
      }
      throwIfAborted(options.signal);
      collectOutputDiagnostics(plan, "canvas", options, undefined, range);
      if (viewport) destroy();
      imageController = new AbortController();
      options.signal?.addEventListener("abort", abortImages, { once: true });
      viewport = vp;
      ensureLayout();
      vp.addEventListener("scroll", onScroll, { passive: true });
      // 视口尺寸变化（弹窗开合/分栏拖动）时重算窗口，不只依赖滚动事件
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() => onScroll());
        resizeObserver.observe(vp);
      }
      onScroll();
    },
    destroy,
    window() {
      return { ...windowState };
    }
  };

  function abortImages(): void { imageController.abort(options.signal?.reason); }
}
