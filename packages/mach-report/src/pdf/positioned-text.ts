import type { GlyphPosition, GlyphRun } from "@pdf-lib/fontkit";
import { beginText, endMarkedContent, endText, PDFHexString, PDFName, PDFOperator, PDFOperatorNames, popGraphicsState, pushGraphicsState, setFillingColor, setFontAndSize, setTextMatrix, showText, type Color, type PDFFont, type PDFPage } from "pdf-lib";

export interface PositionedFontRun { run: GlyphRun; unitsPerEm: number }

/** Tracking separates advancing glyph clusters without displacing attached marks. */
export function glyphTrackingGaps(positions: readonly Pick<GlyphPosition, "xAdvance">[]): number {
  let advancing = 0;
  for (const { xAdvance } of positions) advancing += Number(xAdvance !== 0);
  return Math.max(0, advancing - 1);
}

export function positionedTextWidth({ run, unitsPerEm }: PositionedFontRun, size: number, spacing: number): number {
  return run.advanceWidth * size / unitsPerEm + glyphTrackingGaps(run.positions) * spacing;
}

const pageFonts = new WeakMap<PDFPage, Map<PDFFont, PDFName>>();

function pageFont(page: PDFPage, font: PDFFont): PDFName {
  let fonts = pageFonts.get(page);
  if (!fonts) { fonts = new Map(); pageFonts.set(page, fonts); }
  let name = fonts.get(font);
  if (!name) { name = page.node.newFontDictionary(font.name, font.ref); fonts.set(font, name); }
  return name;
}

export function drawPositionedText(page: PDFPage, font: PDFFont, { run, unitsPerEm }: PositionedFontRun, style: { text: string; x: number; y: number; size: number; spacing: number; color: Color }): void {
  const { glyphs, positions, direction } = run;
  const scale = style.size / unitsPerEm, gaps = glyphTrackingGaps(positions);
  let x = 0, y = 0, clusters = 0;
  // Glyphs follow visual order; ActualText preserves logical order for selection and extraction.
  const properties = page.doc.context.obj({ ActualText: PDFHexString.fromText(style.text) }).toString();
  const span = PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of("Span"), properties]);
  page.pushOperators(pushGraphicsState(), span, beginText(), setFillingColor(style.color), setFontAndSize(pageFont(page, font), style.size));
  try {
    for (let index = 0; index < glyphs.length; index++) {
      const { xAdvance, yAdvance, xOffset, yOffset } = positions[index]!;
      // Fontkit returns visual order. The marks precede their base in RTL runs.
      const previousCluster = direction !== "rtl" && xAdvance === 0;
      const tracking = Math.max(0, Math.min(gaps, clusters - Number(previousCluster))) * style.spacing;
      const glyph = PDFHexString.of(glyphs[index]!.id.toString(16).padStart(4, "0"));
      page.pushOperators(setTextMatrix(1, 0, 0, 1, style.x + (x + xOffset) * scale + tracking, style.y + (y + yOffset) * scale), showText(glyph));
      x += xAdvance;
      y += yAdvance;
      clusters += Number(xAdvance !== 0);
    }
  } finally { page.pushOperators(endText(), endMarkedContent(), popGraphicsState()); }
}
