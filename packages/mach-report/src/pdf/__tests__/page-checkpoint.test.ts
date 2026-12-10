// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import type { RenderPlan } from "../../schema/render-plan";
import { renderPlanToPdf } from "../render-pdf";

function labels(count: number): RenderPlan {
  return { schemaVersion: "page-scheduling", pages: Array.from({ length: count }, (_, index) => ({ pageWidthMm: 80, pageHeightMm: 55, components: [{ kind: "text", leftMm: 4, topMm: 4, widthMm: 72, heightMm: 12, text: `Label ${index}`, style: { fontSize: 8 } }] })) };
}
afterEach(() => vi.restoreAllMocks());

describe("PDF page scheduling", () => {
  it("retains all page progress without creating a fixed timer for every small page", async () => {
    vi.spyOn(Date, "now").mockReturnValue(0);
    const timeout = vi.spyOn(globalThis, "setTimeout"), save = PDFDocument.prototype.save;
    let timersBeforeEncoding = 0;
    vi.spyOn(PDFDocument.prototype, "save").mockImplementation(function (this: PDFDocument, ...args: Parameters<typeof save>) {
      timersBeforeEncoding = timeout.mock.calls.length;
      return save.apply(this, args);
    });
    const onProgress = vi.fn(), result = await renderPlanToPdf(labels(128), { signal: new AbortController().signal, onProgress });
    expect(onProgress.mock.calls).toEqual(Array.from({ length: 128 }, (_, index) => [index + 1, 128]));
    expect(timersBeforeEncoding).toBe(1);
    expect(result.pageErrors).toEqual([]); expect(result.diagnostics).toEqual([]);
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(128);
  });

  it("lets a queued cancellation stop further pages when the shared time slice expires", async () => {
    let now = 0, timer: ReturnType<typeof setTimeout> | undefined;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const controller = new AbortController(), reason = new Error("stop between page slices"), completed: number[] = [];
    const save = vi.spyOn(PDFDocument.prototype, "save");
    try {
      await expect(renderPlanToPdf(labels(128), { signal: controller.signal, onProgress(done) {
        completed.push(done);
        if (done === 1) timer = setTimeout(() => controller.abort(reason), 0);
        if (done === 8) now = 8;
      } })).rejects.toBe(reason);
      expect(completed).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(save).not.toHaveBeenCalled();
    } finally { if (timer !== undefined) clearTimeout(timer); }
  });
});
