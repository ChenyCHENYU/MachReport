// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { encode } from "fast-png";
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import * as core from "../../index";
import type { PlanComponent, RenderPlan } from "../../schema/render-plan";
import { resolvePlanAssets } from "../../output/assets";
import { renderPlanToPdf } from "../render-pdf";

function png(red: number): string {
  return `data:image/png;base64,${Buffer.from(encode({ width: 1, height: 1, channels: 3, data: new Uint8Array([red, 75, 125]) })).toString("base64")}`;
}
const PNG = png(25), OTHER = png(26), payload = PNG.split(",")[1]!, size = Buffer.from(payload, "base64").length;
const image = (imageData?: string): PlanComponent => ({ kind: "qrcode", leftMm: 1, topMm: 1, widthMm: 10, heightMm: 10, ...(imageData ? { imageData } : {}) });
function plan(...components: PlanComponent[]): RenderPlan {
  return { schemaVersion: "pdf-media-reuse", pages: [{ pageWidthMm: 80, pageHeightMm: 55, components }] };
}
async function embeddedPixels(bytes: Uint8Array): Promise<Uint8Array[]> {
  const document = await PDFDocument.load(bytes);
  return document.context.enumerateIndirectObjects().flatMap(([, object]) => object instanceof PDFRawStream && object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image") ? [decodePDFRawStream(object).decode()] : []);
}
afterEach(() => vi.restoreAllMocks());

describe("PDF operation-owned validated image bytes", () => {
  it("decodes one validated image once across preflight, aliases, nested placement and embedding", async () => {
    const nested: PlanComponent = { kind: "rect", leftMm: 15, topMm: 1, widthMm: 20, heightMm: 20, grid: { paddingMm: 0, cells: [[{ children: [image(PNG)] }]] } };
    const input = plan(image(PNG), image(PNG.replace("image/png", "image/PNG")), nested);
    const atob = vi.spyOn(globalThis, "atob");
    const result = await renderPlanToPdf(input, { maxImageBytes: size, maxTotalImageBytes: size, maxImages: 1, maxTotalImagePixels: 1 });
    expect(atob.mock.calls.filter(([value]) => value === payload)).toHaveLength(1);
    expect(result.diagnostics).toEqual([]); expect(result.pageErrors).toEqual([]);
    const pixels = await embeddedPixels(result.bytes);
    expect(pixels).toHaveLength(1); expect([...pixels[0]!]).toEqual([25, 75, 125]);
    expect(input.pages[0]!.components[2]).toBe(nested);
  });

  it("retains JPG/JPEG alias deduplication and embeds the original JPEG bytes", async () => {
    const bytes = readFileSync(new URL("./fixtures/rgb-logo.jpg", import.meta.url)), jpegPayload = bytes.toString("base64");
    const source = `data:image/jpeg;base64,${jpegPayload}`, atob = vi.spyOn(globalThis, "atob");
    const result = await renderPlanToPdf(plan(image(source.replace("image/jpeg", "image/JPG")), image(source)), { maxImages: 1, maxTotalImageBytes: bytes.length });
    expect(atob.mock.calls.filter(([value]) => value === jpegPayload)).toHaveLength(1);
    expect(result.pageErrors).toEqual([]); expect(result.diagnostics).toEqual([]);
    const document = await PDFDocument.load(result.bytes);
    const images = document.context.enumerateIndirectObjects().flatMap(([, object]) => object instanceof PDFRawStream && object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image") ? [object] : []);
    expect(images).toHaveLength(1); expect(Buffer.from(images[0]!.contents)).toEqual(bytes);
  });

  it("shares validated renderer output with existing media without changing source components", async () => {
    const generated = image(), renderer = vi.fn(() => PNG.replace("image/png", "image/PNG"));
    const nested: PlanComponent = { kind: "rect", leftMm: 15, topMm: 1, widthMm: 20, heightMm: 20, grid: { paddingMm: 0, cells: [[{ children: [generated] }]] } };
    const input = plan(image(PNG), generated, nested), atob = vi.spyOn(globalThis, "atob");
    const result = await renderPlanToPdf(input, { assetRenderers: { qrcode: renderer }, assetBudget: { maxAssets: 1 }, maxImages: 1, maxTotalImageBytes: size });
    expect(renderer).toHaveBeenCalledOnce();
    expect(atob.mock.calls.filter(([value]) => value === payload)).toHaveLength(1);
    expect(result.pageErrors).toEqual([]); expect(result.diagnostics).toEqual([]);
    expect(generated.imageData).toBeUndefined();
    expect(await embeddedPixels(result.bytes)).toHaveLength(1);
  });

  it("keeps concurrent export caches and their byte budgets independent", async () => {
    const input = plan(image(PNG)), atob = vi.spyOn(globalThis, "atob");
    const outputs = await Promise.all([renderPlanToPdf(input), renderPlanToPdf(input)]);
    expect(atob.mock.calls.filter(([value]) => value === payload)).toHaveLength(2);
    for (const output of outputs) expect(await embeddedPixels(output.bytes)).toHaveLength(1);
    await expect(renderPlanToPdf(input, { maxImageBytes: size - 1 })).rejects.toMatchObject({ code: "image-budget-exceeded" });
    await renderPlanToPdf(input);
    expect(atob.mock.calls.filter(([value]) => value === payload)).toHaveLength(3);
  });

  it("still charges distinct existing and generated images to the same unique budget", async () => {
    for (const limits of [{ maxImages: 1 }, { maxTotalImageBytes: size }, { maxTotalImagePixels: 1 }]) {
      await expect(renderPlanToPdf(plan(image(PNG), image()), { ...limits, assetRenderers: { qrcode: () => OTHER } })).rejects.toMatchObject({ code: "image-budget-exceeded" });
    }
    const result = await renderPlanToPdf(plan(image(PNG), image()), { maxImages: 2, maxTotalImageBytes: size * 2, maxTotalImagePixels: 2, assetRenderers: { qrcode: () => OTHER } });
    expect(result.diagnostics).toEqual([]); expect(result.pageErrors).toEqual([]);
    expect(await embeddedPixels(result.bytes)).toHaveLength(2);
  });

  it("preserves invalid-image diagnostics and strict rejection instead of caching a failed inspection", async () => {
    const bad = "data:image/png;base64,eA==", atob = vi.spyOn(globalThis, "atob");
    const result = await renderPlanToPdf(plan(image(bad)));
    expect(atob.mock.calls.filter(([value]) => value === "eA==")).toHaveLength(2);
    expect(result.pageErrors).toHaveLength(1);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: "invalid-image-data", componentIndex: 0 }));
    await expect(renderPlanToPdf(plan(image(bad)), { fidelity: "strict" })).rejects.toMatchObject({ code: "output-fidelity" });
  });

  it("does not embed prepared media after an adapter cancels the operation", async () => {
    const controller = new AbortController(), reason = new Error("cancel prepared image");
    const embed = vi.spyOn(PDFDocument.prototype, "embedPng");
    await expect(renderPlanToPdf(plan(image(PNG), image()), { signal: controller.signal, assetRenderers: { qrcode: () => { controller.abort(reason); return PNG; } } })).rejects.toBe(reason);
    expect(embed).not.toHaveBeenCalled();
  });

  it("does not expose a retained media cache in the public preparation result or core API", async () => {
    const result = await resolvePlanAssets(plan(image(PNG)));
    expect(Object.keys(result)).toEqual(["plan", "diagnostics"]);
    expect(core).not.toHaveProperty("assetImageInspector");
    expect(core).not.toHaveProperty("outputImageInspector");
  });
});
