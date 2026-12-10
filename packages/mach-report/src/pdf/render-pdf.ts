import { createPdfGraphicsStyle, textOnlyStyle } from "./graphics-style";
import { justificationChunks } from "../render/justification";
import { resolveGridCellStyle } from "../render/cell-style";
import { dataBarBox } from "../render/data-bar";
import { outputCheckpoint, createOutputScheduler, type OutputTaskOptions } from "../output/progress";
import { PDFDocument, StandardFonts, rgb, pushGraphicsState, popGraphicsState, rectangle, clip, endPath, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { drawPdfRichText } from "./rich-text";
import { createPdfFontEmbedding, type PdfFontEmbedding } from "./font-embedding";
import { drawPositionedText, positionedTextWidth, type PositionedFontRun } from "./positioned-text";
import type { ComponentStyle, PlanComponent, RenderPlan } from "../schema/render-plan";
import { collectOutputDiagnostics, OutputFidelityError, type OutputDiagnostic } from "../output/capabilities";
import { createImageMediaInspector, ImageMediaError, outputImageInspector, type ImageMediaOptions } from "../output/media";
import { createDiagnosticCollector, createDiagnosticMessages, type DiagnosticSummary } from "../output/diagnostic-collector";
import { notifyOutputDiagnostic } from "../output/diagnostic-notification";
import { resolvePlanAssets, type AssetRenderOptions } from "../output/assets";
import { resolveGridStrokes } from "../render/grid-strokes";
import {
  heuristicMeasurer,
  isImageBackedComponent,
  isRichText,
  resolveBoxBorders,
  resolveFontSize,
  resolveLineHeight,
  resolveStroke,
  resolveGridLayout,
  wrapText,
  type TextMeasurer
} from "../index";

export interface PdfRenderOptions extends AssetRenderOptions, OutputTaskOptions, ImageMediaOptions {
  /** 嵌入字体字节（TTF，如黑体）；缺省用 Helvetica（不支持 CJK） */
  customFontBytes?: Uint8Array | ArrayBuffer;
  customFontName?: string;
  /** Explicit faces preserve bold/italic; missing faces fall back to regular and emit a fidelity warning. */
  customFontFaces?: {
    regular: Uint8Array | ArrayBuffer;
    bold?: Uint8Array | ArrayBuffer;
    italic?: Uint8Array | ArrayBuffer;
    boldItalic?: Uint8Array | ArrayBuffer;
  };
  /** 文本测量器（默认启发式；与分页/Canvas 注入同一实例可消除折行差异） */
  measurer?: TextMeasurer;
}

/**
 * PDF 文档句柄（不透明最小面）：结构化仅暴露 save()，
 * 避免在公共类型面泄漏 pdf-lib 类型（引擎保持零运行时依赖声明）。
 */
export type PdfDocumentHandle = {
  save(): Promise<Uint8Array>;
};

export interface PdfRenderResult {
  pdfDoc: PdfDocumentHandle;
  bytes: Uint8Array;
  pageErrors: string[];
  pageErrorCount?: number;
  unsupportedTextCount: number;
  /** 保真度降级清单（富文本转纯文本、图片格式不支持等），供上层提示 */
  fidelityWarnings: string[];
  fidelityWarningCount?: number;
  diagnostics: OutputDiagnostic[];
  diagnosticSummary?: DiagnosticSummary<OutputDiagnostic>;
}

const MM_TO_PT = 72 / 25.4;
/** 分页 mm→PDF pt 的浮点往返误差；小于可见排版差异，不能吞掉真实高度不足。 */
const TEXT_HEIGHT_EPSILON_PT = 0.01;

function mmToPt(mm: number): number {
  return (mm || 0) * MM_TO_PT;
}

function colorOf(value: string | undefined, fallback: [number, number, number] = [0, 0, 0]) {
  if (!value) return rgb(fallback[0], fallback[1], fallback[2]);
  const hex = value.replace("#", "");
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    return rgb(
      parseInt(hex.slice(0, 2), 16) / 255,
      parseInt(hex.slice(2, 4), 16) / 255,
      parseInt(hex.slice(4, 6), 16) / 255
    );
  }
  return rgb(fallback[0], fallback[1], fallback[2]);
}

const fontCharacterSets = new WeakMap<PDFFont, ReadonlySet<number>>();

function fontSupportsText(font: PDFFont, text: string): boolean {
  let characterSet = fontCharacterSets.get(font);
  if (!characterSet) {
    characterSet = new Set(font.getCharacterSet());
    fontCharacterSets.set(font, characterSet);
  }
  // Fontkit can encode unsupported Unicode as .notdef without throwing.
  for (const character of text) if (!characterSet.has(character.codePointAt(0)!)) return false;
  return true;
}

function encodeText(font: PDFFont, text: string): { encoded: string; supported: boolean } {
  try {
    if (!fontSupportsText(font, text)) return { encoded: "", supported: false };
    font.encodeText(text);
    return { encoded: text, supported: true };
  } catch {
    return { encoded: "", supported: false };
  }
}

function positionText(embedding: PdfFontEmbedding, font: PDFFont, text: string): PositionedFontRun | undefined {
  try { return fontSupportsText(font, text) ? embedding.position(font, text) : undefined; }
  catch { return undefined; }
}

interface PdfRenderer {
  graphics: ReturnType<typeof createPdfGraphicsStyle>;
  signal?: AbortSignal;
  schedule: ReturnType<typeof createOutputScheduler>;
  document: PDFDocument;
  fonts: { regular: PDFFont; bold: PDFFont; italic: PDFFont; boldItalic: PDFFont };
  customFont?: PDFFont;
  customFontFaces?: PdfRenderOptions["customFontFaces"];
  embedding: PdfFontEmbedding;
  measurer: TextMeasurer;
  imageCache: Map<string, Promise<PDFImage | null>>;
  inspectImage: ReturnType<typeof createImageMediaInspector>;
  fidelityWarnings: ReturnType<typeof createDiagnosticMessages>;
  styleWarnings: Set<string>;
  unsupportedTextCount: number;
}

interface TextBox {
  x: number;
  yTop: number;
  width: number;
  height: number;
}

function componentBox(comp: PlanComponent, pageHeightPt: number): TextBox {
  return {
    x: mmToPt(comp.leftMm),
    yTop: pageHeightPt - mmToPt(comp.topMm),
    width: mmToPt(comp.widthMm),
    height: mmToPt(comp.heightMm)
  };
}

function fontForStyle(renderer: PdfRenderer, style: ComponentStyle): PDFFont {
  if (style.bold && style.italic) return renderer.fonts.boldItalic;
  if (style.bold) return renderer.fonts.bold;
  if (style.italic) return renderer.fonts.italic;
  return renderer.fonts.regular;
}

function warnStyle(renderer: PdfRenderer, key: string, message: string, location: string): void {
  if (renderer.styleWarnings.has(key)) return;
  renderer.styleWarnings.add(key);
  renderer.fidelityWarnings.push(`${location}: ${message}`);
}

function checkTextStyle(renderer: PdfRenderer, style: ComponentStyle, location: string): void {
  const faces = renderer.customFontFaces;
  const missingFace = style.bold && style.italic ? !faces?.boldItalic : style.bold ? !faces?.bold : style.italic ? !faces?.italic : false;
  if (renderer.customFont && missingFace) {
    warnStyle(renderer, "custom-font-weight", "自定义 PDF 字体只提供单个字面，粗体/斜体按该字体自身字形导出", location);
  }
  if (style.fontFamily && style.fontFamily.trim().toLowerCase() !== "helvetica" && !renderer.customFont) warnStyle(renderer, "font-family", "PDF 字体族需提供 customFontBytes；当前使用内置 Helvetica", location);
}

/** Standard PDF faces use glyph widths and adjacent-pair kerning. */
function standardPrefixAdvance(font: PDFFont, size: number): (character: string) => number {
  let advance = 0, previous = "", previousWidth = 0;
  const scale = size / 1000;
  return character => {
    const width = font.widthOfTextAtSize(character, 1000);
    // A pair adds the new glyph and the kerning of the preceding pair.
    advance += previous ? font.widthOfTextAtSize(previous + character, 1000) - previousWidth : width;
    previous = character;
    previousWidth = width;
    return (advance - width) * scale;
  };
}

function drawTextLine(renderer: PdfRenderer, page: PDFPage, line: string, style: ComponentStyle, box: TextBox, baseline: number): void {
  if (!line) return;
  const font = fontForStyle(renderer, style);
  if (renderer.customFont && (style.letterSpacing ?? 0) === 0) {
    renderer.embedding.reuseLineLayout(font, line, () => drawFontLine(renderer, page, font, line, style, box, baseline));
  } else drawFontLine(renderer, page, font, line, style, box, baseline);
}

function drawFontLine(renderer: PdfRenderer, page: PDFPage, font: PDFFont, line: string, style: ComponentStyle, box: TextBox, baseline: number): void {
  const size = resolveFontSize(style).fontSizePt;
  const spacing = style.letterSpacing ?? 0;
  const customSpaced = !!renderer.customFont && spacing !== 0;
  const positioned = customSpaced ? positionText(renderer.embedding, font, line) : undefined;
  const encoded = customSpaced ? (positioned ? line : "") : encodeText(font, line).encoded;
  if (!encoded) { renderer.unsupportedTextCount++; return; }
  const characters = spacing && !positioned ? Array.from(encoded) : [];
  const width = positioned ? positionedTextWidth(positioned, size, spacing) : font.widthOfTextAtSize(encoded, size) + Math.max(0, characters.length - 1) * spacing;
  let x = box.x;
  if (style.align === "center") x += (box.width - width) / 2;
  else if (style.align === "right") x += box.width - width;
  const color = colorOf(style.color);
  if (positioned) drawPositionedText(page, font, positioned, { text: encoded, x, y: baseline, size, spacing, color });
  else if (spacing) {
    const standardAdvance = standardPrefixAdvance(font, size);
    characters.forEach((character, index) => {
      page.drawText(character, { x: x + standardAdvance(character) + index * spacing, y: baseline, size, font, color });
    });
  } else page.drawText(encoded, { x, y: baseline, size, font, color });
  if (style.underline) {
    page.drawLine({ start: { x, y: baseline - 1 }, end: { x: x + width, y: baseline - 1 }, thickness: Math.max(0.4, size / 20), color });
  }
}

function drawTextLines(renderer: PdfRenderer, page: PDFPage, lines: PdfTextLine[], style: ComponentStyle, box: TextBox): void {
  const allLines = lines;
  const fontSize = resolveFontSize(style).fontSizePt;
  const lineHeight = fontSize * resolveLineHeight(style);
  const textHeight = allLines.length * lineHeight;
  let top = box.yTop;
  if (style.verticalAlign === "middle") top -= (box.height - textHeight) / 2;
  else if (style.verticalAlign === "bottom") top -= box.height - textHeight;
  allLines.forEach((line, index) => {
    const baseline = top - fontSize - index * lineHeight;
    if (style.align === "justify" && line.justify) drawJustifiedLine(renderer, page, line.text, style, box, baseline);
    else drawTextLine(renderer, page, line.text, style, box, baseline);
  });
}

function wrappedLines(renderer: PdfRenderer, text: string, widthMm: number, style: ComponentStyle): string[] {
  if (!text) return [];
  return wrapText(text, Math.max(0, widthMm), {
    fontSizePt: resolveFontSize(style).fontSizePt,
    bold: style.bold,
    italic: style.italic,
    fontFamily: style.fontFamily,
    letterSpacingPt: style.letterSpacing
  }, renderer.measurer);
}

interface PdfTextLine { text: string; justify: boolean }
function paragraphTextLines(renderer: PdfRenderer, text: string, widthMm: number, style: ComponentStyle): PdfTextLine[] {
  if (!text) return [];
  return text.split(/\r\n|\r|\n/).flatMap(paragraph => {
    const lines = paragraph ? wrappedLines(renderer, paragraph, widthMm, style) : [""];
    return lines.map((text, index) => ({ text, justify: index < lines.length - 1 }));
  });
}
function textComponentLines(renderer: PdfRenderer, comp: PlanComponent): PdfTextLine[] {
  // DOM renders each precomputed line as its own block, whose final line is never expanded.
  if (Array.isArray(comp.lines) && comp.lines.length) return comp.lines.flatMap(line => line.split(/\r\n|\r|\n/).map(text => ({ text, justify: false })));
  return paragraphTextLines(renderer, comp.text ?? "", comp.widthMm, comp.style ?? {});
}
function drawJustifiedLine(renderer: PdfRenderer, page: PDFPage, text: string, style: ComponentStyle, box: TextBox, baseline: number): void {
  text = text.trimEnd();
  const chunks = justificationChunks(text), font = fontForStyle(renderer, style), size = resolveFontSize(style).fontSizePt;
  // Validate the complete string before measuring; missing glyphs retain the normal diagnostic path.
  if (chunks.length < 2 || !encodeText(font, text).supported) { drawTextLine(renderer, page, text, style, box, baseline); return; }
  const spacing = style.letterSpacing ?? 0;
  const widths = chunks.map(chunk => {
    const positioned = renderer.customFont && spacing ? positionText(renderer.embedding, font, chunk) : undefined;
    return positioned ? positionedTextWidth(positioned, size, spacing) + spacing : font.widthOfTextAtSize(chunk, size) + Array.from(chunk).length * spacing;
  });
  const naturalWidth = widths.reduce((sum, width) => sum + width, 0) - spacing;
  const extra = Math.max(0, box.width - naturalWidth) / (chunks.length - 1);
  let x = box.x;
  chunks.forEach((chunk, index) => {
    drawTextLine(renderer, page, chunk, { ...style, align: "left" }, { ...box, x }, baseline);
    x += widths[index]! + extra;
  });
}

function drawTextComponent(renderer: PdfRenderer, page: PDFPage, comp: PlanComponent, box: TextBox, location: string): void {
  drawBackground(page, box, comp.style?.backgroundColor);
  page.pushOperators(pushGraphicsState(), rectangle(box.x, box.yTop - box.height, box.width, box.height), clip(), endPath());
  try { drawTextPayload(renderer, page, comp, box, location); }
  finally { page.pushOperators(popGraphicsState()); }
}
function drawTextPayload(renderer: PdfRenderer, page: PDFPage, comp: PlanComponent, box: TextBox, location: string): void {
  const style = comp.style ?? {};
  checkTextStyle(renderer, style, location);
  if (isRichText(comp)) {
    const overflow = drawPdfRichText({ ...comp, style: textOnlyStyle(style) }, box, {
      measure(text, runStyle) {
        const font = fontForStyle(renderer, runStyle), size = resolveFontSize(runStyle).fontSizePt;
        try { return font.widthOfTextAtSize(text, size) + (runStyle.letterSpacing ?? 0); } catch { return size; }
      },
      draw(text, runStyle, x, baseline, width) {
        checkTextStyle(renderer, runStyle, location);
        const size = resolveFontSize(runStyle).fontSizePt;
        const runBox = { x, yTop: baseline + size, width, height: size * resolveLineHeight(runStyle) };
        drawBackground(page, runBox, runStyle.backgroundColor);
        drawTextLine(renderer, page, text, runStyle, { ...box, x, width }, baseline);
      }
    });
    if (overflow) renderer.fidelityWarnings.push(`${location}: 富文本超出组件高度，请增加高度`);
    return;
  }
  const lines = textComponentLines(renderer, comp);
  const count = lines.length;
  if (count * resolveFontSize(style).fontSizePt * resolveLineHeight(style) > box.height + TEXT_HEIGHT_EPSILON_PT) {
    renderer.fidelityWarnings.push(`${location}: 文本行高超出组件高度，文字按组件边界裁切`);
  }
  drawTextLines(renderer, page, lines, style, box);
}

function embedImage(renderer: PdfRenderer, dataUrl: string): Promise<PDFImage | null> {
  if (!/^data:image\/(png|jpe?g);base64,/i.test(dataUrl)) return Promise.resolve(null);
  const image = renderer.inspectImage(dataUrl);
  const cached = renderer.imageCache.get(image.dataUrl);
  if (cached) return cached;
  const promise = image.extension === "png" ? renderer.document.embedPng(image.bytes) : renderer.document.embedJpg(image.bytes);
  renderer.imageCache.set(image.dataUrl, promise);
  return promise;
}

function drawBackground(page: PDFPage, box: TextBox, background: string | undefined): void {
  if (!background) return;
  page.drawRectangle({
    x: box.x, y: box.yTop - box.height,
    width: box.width, height: box.height,
    color: colorOf(background, [1, 1, 1])
  });
}

function drawBorderLine(page: PDFPage, style: ComponentStyle | undefined, start: { x: number; y: number }, end: { x: number; y: number }): void {
  const stroke = resolveStroke(style);
  page.drawLine({ start, end, thickness: Math.max(0.1, stroke.widthPt), color: colorOf(stroke.color, [0.2, 0.2, 0.2]) });
}

function drawBoxBorders(page: PDFPage, style: ComponentStyle | undefined, box: TextBox): void {
  const borders = resolveBoxBorders(style);
  const right = box.x + box.width;
  const bottom = box.yTop - box.height;
  if (borders.top) drawBorderLine(page, style, { x: box.x, y: box.yTop }, { x: right, y: box.yTop });
  if (borders.right) drawBorderLine(page, style, { x: right, y: box.yTop }, { x: right, y: bottom });
  if (borders.bottom) drawBorderLine(page, style, { x: right, y: bottom }, { x: box.x, y: bottom });
  if (borders.left) drawBorderLine(page, style, { x: box.x, y: bottom }, { x: box.x, y: box.yTop });
}

function drawGridEdges(page: PDFPage, comp: PlanComponent, box: TextBox, layout: ReturnType<typeof resolveGridLayout>): void {
  for (const edge of resolveGridStrokes(layout, comp)) {
    const style = { borderColor: edge.color, lineWidthPt: edge.widthPt };
    if (edge.kind === "v") {
      drawBorderLine(page, style,
        { x: box.x + mmToPt(edge.pos), y: box.yTop - mmToPt(edge.to) },
        { x: box.x + mmToPt(edge.pos), y: box.yTop - mmToPt(edge.from) });
    } else {
      drawBorderLine(page, style,
        { x: box.x + mmToPt(edge.from), y: box.yTop - mmToPt(edge.pos) },
        { x: box.x + mmToPt(edge.to), y: box.yTop - mmToPt(edge.pos) });
    }
  }
}

async function drawGridCell(
  renderer: PdfRenderer, page: PDFPage, comp: PlanComponent,
  cell: ReturnType<typeof resolveGridLayout>["cells"][number], origin: TextBox, location: string
): Promise<void> {
  const style = resolveGridCellStyle(comp.style, cell.cell);
  const box = {
    x: origin.x + mmToPt(cell.xMm), yTop: origin.yTop - mmToPt(cell.yMm),
    width: mmToPt(cell.widthMm), height: mmToPt(cell.heightMm)
  };
  await renderer.graphics.group(page, cell.cell.style, box, async page => {
  drawBackground(page, box, style.backgroundColor);

  checkTextStyle(renderer, style, location);
  const paddingMm = comp.grid?.paddingMm ?? 0.5;
  const bar = dataBarBox(cell.cell.dataBar, cell.widthMm, cell.heightMm, paddingMm);
  const padding = mmToPt(paddingMm);
  const indentMm = cell.cell.indentMm ?? 0, indent = mmToPt(indentMm);
  const content = {
    x: box.x + padding + indent, yTop: box.yTop - padding,
    width: Math.max(0, box.width - 2 * padding - indent), height: Math.max(0, box.height - 2 * padding)
  };
  page.pushOperators(pushGraphicsState(), rectangle(content.x, content.yTop - content.height, content.width, content.height), clip(), endPath());
  try {
    drawCellText(renderer, page, cell.cell, style, content, location);
    for (const child of cell.cell.children ?? []) {
      const positioned = { ...child, leftMm: content.x * 25.4 / 72 + child.leftMm, topMm: -content.yTop * 25.4 / 72 + child.topMm };
      await drawComponent(renderer, page, positioned, 0, location);
    }
  } finally { page.pushOperators(popGraphicsState()); }
  if (bar) page.drawRectangle({ x: box.x + mmToPt(bar.x), y: box.yTop - mmToPt(bar.y + bar.height), width: mmToPt(bar.width), height: mmToPt(bar.height), color: colorOf(bar.color), opacity: .35 });
  });
}

function drawCellText(renderer: PdfRenderer, page: PDFPage, cell: import("../schema/render-plan").GridCell, style: ComponentStyle, content: TextBox, location: string): void {
  if (cell.richParagraphs?.length) {
    drawTextComponent(renderer, page, { kind: "text", leftMm: 0, topMm: 0, widthMm: content.width * 25.4 / 72, heightMm: content.height * 25.4 / 72, richParagraphs: cell.richParagraphs, style: { verticalAlign: "middle", ...style } }, content, location);
    return;
  }
  if (!cell.text) return;
  const lines = paragraphTextLines(renderer, cell.text, content.width * 25.4 / 72, style);
  const lineHeight = resolveFontSize(style).fontSizePt * resolveLineHeight(style);
  const capacity = Math.floor((content.height + TEXT_HEIGHT_EPSILON_PT) / lineHeight);
  if (lines.length > capacity) renderer.fidelityWarnings.push(`${location}: 单元格文本超出可用高度，PDF 文本裁切；请增加行高或减少字号（${lines.length} 行，可容纳 ${capacity} 行）`);
  drawTextLines(renderer, page, lines.slice(0, Math.max(1, capacity)), { verticalAlign: "middle", ...style }, content);
}

async function drawGrid(renderer: PdfRenderer, page: PDFPage, comp: PlanComponent, box: TextBox, location: string): Promise<void> {
  const layout = resolveGridLayout(comp.grid!, comp.widthMm, comp.heightMm);
  drawBackground(page, box, comp.style?.backgroundColor);
  // 底色先绘制，边框最后一次绘制，避免重复外框与覆盖内部网格线。
  for (const cell of layout.cells) {
    await drawGridCell(renderer, page, comp, cell, box, `${location} cell ${cell.ri + 1}:${cell.ci + 1}`);
    const pause = renderer.schedule(); if (pause) await pause;
  }
  drawGridEdges(page, comp, box, layout);
}

function drawShape(page: PDFPage, comp: PlanComponent, box: TextBox): boolean {
  if (comp.kind === "rect") {
    drawBackground(page, box, comp.style?.backgroundColor);
    drawBoxBorders(page, comp.style, box);
    return true;
  }
  if (comp.kind === "line") {
    const style = { ...comp.style, borderColor: comp.style?.lineColor ?? comp.style?.borderColor };
    const startY = comp.lineDirection === "up" ? box.yTop - box.height : comp.lineDirection === "down" ? box.yTop : box.yTop - box.height / 2;
    const endY = comp.lineDirection === "up" ? box.yTop : comp.lineDirection === "down" ? box.yTop - box.height : box.yTop - box.height / 2;
    drawBorderLine(page, style,
      { x: box.x, y: startY },
      { x: box.x + box.width, y: endY });
    return true;
  }
  if (comp.kind === "ellipse") {
    const stroke = resolveStroke(comp.style);
    page.drawEllipse({
      x: box.x + box.width / 2, y: box.yTop - box.height / 2,
      xScale: box.width / 2, yScale: box.height / 2,
      color: comp.style?.backgroundColor ? colorOf(comp.style.backgroundColor, [1, 1, 1]) : undefined,
      borderColor: colorOf(stroke.color, [0.2, 0.2, 0.2]),
      borderWidth: Math.max(0.1, stroke.widthPt)
    });
    return true;
  }
  return false;
}

async function drawComponent(renderer: PdfRenderer, page: PDFPage, comp: PlanComponent, pageHeightPt: number, location: string): Promise<void> {
  checkCancelled(renderer.signal);
  const box = componentBox(comp, pageHeightPt);
  await renderer.graphics.group(page, comp.style, box, async page => {
  if (isImageBackedComponent(comp)) {
    const image = await embedImage(renderer, comp.imageData!);
    if (image) {
      const ratio = Math.min(box.width / image.width, box.height / image.height), width = image.width * ratio, height = image.height * ratio;
      page.drawImage(image, { x: box.x + (box.width - width) / 2, y: box.yTop - (box.height + height) / 2, width, height });
    }
    else renderer.fidelityWarnings.push(`${location}: 图片仅支持 data:image/(png|jpeg) base64，已跳过`);
  } else if (comp.grid) {
    await drawGrid(renderer, page, comp, box, location);
  } else if (comp.kind === "text") {
    drawTextComponent(renderer, page, comp, box, location);
  } else if (!drawShape(page, comp, box)) {
    if (comp.text) drawTextComponent(renderer, page, comp, box, location);
    else renderer.fidelityWarnings.push(`${location}: 组件类型 ${comp.kind} 缺少可导出的图片或文本，已跳过`);
  }
  });
}

async function createRenderer(document: PDFDocument, options: PdfRenderOptions, onWarning: (message: string) => void, inspectImage: PdfRenderer["inspectImage"]): Promise<PdfRenderer> {
  const embedding = createPdfFontEmbedding(document);
  const regularBytes = options.customFontFaces?.regular ?? options.customFontBytes;
  const fontCache = new Map<Uint8Array | ArrayBuffer, Promise<PDFFont>>();
  const customFont = regularBytes
    // fontkit 的子集重写可能损坏 CJK 轮廓：字符可提取却在阅读器中不可见。
    // 完整嵌入优先保证输出可见性；宿主仍可提供预先验证的字体子集来控制体积。
    ? await embedFontBytes(embedding, regularBytes, fontCache)
    : undefined;
  const [regular, bold, italic, boldItalic] = await Promise.all([
    document.embedFont(StandardFonts.Helvetica), document.embedFont(StandardFonts.HelveticaBold),
    document.embedFont(StandardFonts.HelveticaOblique), document.embedFont(StandardFonts.HelveticaBoldOblique)
  ]);
  const fonts = customFont ? {
    regular: customFont,
    bold: await embedFace(embedding, options.customFontFaces?.bold, customFont, fontCache),
    italic: await embedFace(embedding, options.customFontFaces?.italic, customFont, fontCache),
    boldItalic: await embedFace(embedding, options.customFontFaces?.boldItalic, customFont, fontCache)
  } : { regular, bold, italic, boldItalic };
  return {
    graphics: createPdfGraphicsStyle(document), signal: options.signal, schedule: createOutputScheduler(options), document, fonts, customFont, customFontFaces: options.customFontFaces, embedding,
    measurer: options.measurer ?? heuristicMeasurer,
    imageCache: new Map(), inspectImage, fidelityWarnings: createDiagnosticMessages(options.diagnosticLimit, onWarning), styleWarnings: new Set(), unsupportedTextCount: 0
  };
}

async function embedFace(embedding: PdfFontEmbedding, bytes: Uint8Array | ArrayBuffer | undefined, fallback: PDFFont, cache: Map<Uint8Array | ArrayBuffer, Promise<PDFFont>>): Promise<PDFFont> {
  return bytes ? embedFontBytes(embedding, bytes, cache) : fallback;
}

function embedFontBytes(embedding: PdfFontEmbedding, bytes: Uint8Array | ArrayBuffer, cache: Map<Uint8Array | ArrayBuffer, Promise<PDFFont>>): Promise<PDFFont> {
  let font = cache.get(bytes);
  if (!font) { font = embedding.embed(bytes); cache.set(bytes, font); }
  return font;
}

function pdfDiagnosticDetails(renderer: PdfRenderer, errors: ReturnType<typeof createDiagnosticMessages>, diagnostics: ReturnType<typeof createDiagnosticCollector<OutputDiagnostic>>, limit?: number): Pick<PdfRenderResult, "pageErrors" | "pageErrorCount" | "fidelityWarnings" | "fidelityWarningCount" | "diagnostics" | "diagnosticSummary"> {
  return { pageErrors: errors.entries, fidelityWarnings: renderer.fidelityWarnings.entries, diagnostics: diagnostics.entries,
    ...(limit === undefined ? {} : { fidelityWarningCount: renderer.fidelityWarnings.total, pageErrorCount: errors.total, diagnosticSummary: diagnostics.snapshot() }) };
}

export async function renderPlanToPdf(plan: RenderPlan, options: PdfRenderOptions = {}): Promise<PdfRenderResult> {
  let inspectImage: ReturnType<typeof createImageMediaInspector> | undefined;
  const getImageInspector = () => inspectImage ??= createImageMediaInspector(options);
  const assetOptions = { ...options, format: "pdf" as const, [outputImageInspector]: getImageInspector };
  const prepared = await resolvePlanAssets(plan, assetOptions);
  plan = prepared.plan;
  const diagnostics = collectOutputDiagnostics(plan, "pdf", options, prepared);
  const initialDiagnosticCount = diagnostics.entries.length;
  const initialEntries = options.diagnosticLimit === undefined ? undefined : new Set(diagnostics.entries);
  const pdfDoc = await PDFDocument.create();
  let activeWarnings: { collector: ReturnType<typeof createDiagnosticCollector<OutputDiagnostic>>; location: Omit<OutputDiagnostic, "code" | "message"> } | undefined;
  const renderer = await createRenderer(pdfDoc, options, message => activeWarnings?.collector.push({ ...activeWarnings.location, code: "output-degraded", message }), getImageInspector());
  const pageErrors = createDiagnosticMessages(options.diagnosticLimit);
  for (const [pageIndex, planPage] of plan.pages.entries()) {
    checkCancelled(options.signal);
    const widthPt = mmToPt(planPage.pageWidthMm);
    const heightPt = mmToPt(planPage.pageHeightMm);
    if (widthPt > 14_400 || heightPt > 14_400) {
      const message = `page ${pageIndex + 1}: PDF 页面超过常规阅读器的 200 英寸尺寸范围，阅读器可能裁切；建议选择标准纸型或分拆宽表`;
      renderer.fidelityWarnings.push(message);
      diagnostics.push({ code: "output-degraded", severity: "warning", format: "pdf", pageIndex, componentIndex: -1, kind: "page", message });
    }
    const page = pdfDoc.addPage([widthPt, heightPt]);
    for (const [componentIndex, comp] of planPage.components.entries()) {
      checkCancelled(options.signal);
      const location = `page ${pageIndex + 1} ${comp.nid ?? comp.kind}`;
      const previousUnsupported = renderer.unsupportedTextCount;
      const locationDiagnostic = { severity: "warning" as const, format: "pdf" as const, pageIndex, componentIndex, kind: comp.kind, nid: comp.nid };
      activeWarnings = { collector: createDiagnosticCollector<OutputDiagnostic>(options.diagnosticLimit), location: locationDiagnostic };
      try {
        await drawComponent(renderer, page, comp, heightPt, location);
      } catch (error) {
        if (error instanceof ImageMediaError && error.code === "image-budget-exceeded") throw error;
        pageErrors.push(`page ${pageIndex + 1} comp ${comp.nid ?? comp.kind}: ${String(error)}`);
        diagnostics.push({ code: error instanceof ImageMediaError ? error.code : "component-render-failed", severity: "warning", format: "pdf", pageIndex, componentIndex, kind: comp.kind, nid: comp.nid, message: String(error) });
      }
      if (renderer.unsupportedTextCount > previousUnsupported) diagnostics.push({ ...locationDiagnostic, code: "unsupported-text", message: "Text contains characters missing from the output font." });
      if (options.diagnosticLimit === undefined) activeWarnings.collector.entries.forEach(entry => diagnostics.push(entry));
      else diagnostics.merge(activeWarnings.collector.snapshot());
      activeWarnings = undefined;
    }
    await outputCheckpoint(options, pageIndex + 1, plan.pages.length, renderer.schedule);
  }
  checkCancelled(options.signal);
  const added = initialEntries ? diagnostics.entries.filter(entry => !initialEntries.has(entry)) : diagnostics.entries.slice(initialDiagnosticCount);
  added.forEach(entry => notifyOutputDiagnostic(entry, options));
  if (options.fidelity === "strict" && diagnostics.total) throw new OutputFidelityError(diagnostics.entries, options.diagnosticLimit === undefined ? undefined : diagnostics.snapshot());
  await renderer.embedding.finalize();
  const bytes = await pdfDoc.save();
  checkCancelled(options.signal);
  return {
    pdfDoc, bytes, unsupportedTextCount: renderer.unsupportedTextCount,
    ...pdfDiagnosticDetails(renderer, pageErrors, diagnostics, options.diagnosticLimit)
  };
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}
