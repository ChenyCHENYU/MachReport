import { describe, expect, it, vi } from "vitest";
import { createCanvasPager, measurePageSizePx, renderPageThumbnail, renderPlanToCanvas, renderPlanToCanvasAsync, renderPlanToImages } from "../render/canvas";
import type { RenderPlan } from "../schema/render-plan";

const plan: RenderPlan = {
  schemaVersion: "t",
  pages: [
    {
      pageWidthMm: 210,
      pageHeightMm: 297,
      components: [
        {
          kind: "text",
          leftMm: 10,
          topMm: 10,
          widthMm: 100,
          heightMm: 10,
          text: "Canvas 后端",
          style: { fontSize: 14, bold: true }
        }
      ]
    }
  ]
};

describe("measurePageSizePx（纯计算）", () => {
  it("A4@96dpi = 794x1123", () => {
    const { widthPx, heightPx } = measurePageSizePx({ pageWidthMm: 210, pageHeightMm: 297 });
    expect(widthPx).toBe(794);
    expect(heightPx).toBe(1123);
  });

  it("dpi 缩放线性", () => {
    const a = measurePageSizePx({ pageWidthMm: 100, pageHeightMm: 100 }, 96);
    const b = measurePageSizePx({ pageWidthMm: 100, pageHeightMm: 100 }, 192);
    expect(b.widthPx).toBe(a.widthPx * 2);
  });

  it("非法尺寸兜底最小 1px", () => {
    expect(measurePageSizePx({ pageWidthMm: 0, pageHeightMm: -5 }).widthPx).toBe(1);
  });
});

describe("renderPlanToCanvas", () => {
  it("无 2D 环境抛明确错误（happy-dom），真浏览器由 E2E 覆盖", () => {
    const canvas = document.createElement("canvas");
    const supported = canvas.getContext != null && canvas.getContext("2d") != null;
    if (!supported) {
      expect(() => renderPlanToCanvas(plan)).toThrowError(/不支持 Canvas 2D/);
      return;
    }
    const { canvases } = renderPlanToCanvas(plan, { dpr: 2 });
    expect(canvases).toHaveLength(1);
    const { widthPx } = measurePageSizePx({ pageWidthMm: 210, pageHeightMm: 297 });
    expect(canvases[0]!.width).toBe(widthPx * 2);
  });
});

function stubCanvas() {
  const ctx = { scale: vi.fn(), fillRect: vi.fn(), setTransform: vi.fn() } as unknown as CanvasRenderingContext2D;
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  const encode = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new Blob(["canvas"])));
  return () => { context.mockRestore(); encode.mockRestore(); };
}

describe("selected Canvas pages", () => {
  it("preflights strict pager assets without rejecting a configured renderer or generating offscreen pages", () => {
    const host = document.createElement("div");
    const page = { pageWidthMm: 50, pageHeightMm: 30, components: [{ kind: "qrcode" as const, leftMm: 0, topMm: 0, widthMm: 20, heightMm: 20 }] };
    const input = { schemaVersion: "test", pages: [page, page] };
    const qrcode = vi.fn(() => "data:image/svg+xml,%3Csvg%2F%3E");
    const pager = createCanvasPager(input, { fidelity: "strict", assetRenderers: { qrcode } });
    try {
      pager.attach(host);
      expect(qrcode).not.toHaveBeenCalled();
      expect(() => createCanvasPager(input, { fidelity: "strict" }).attach(host)).toThrow(/missing-image/);
    } finally { pager.destroy(); }
  });

  it("rejects unsafe bitmaps before replacing the pager host, checking only selected pages", () => {
    const host = document.createElement("div");
    host.textContent = "current preview";
    const input = { schemaVersion: "test", pages: [{ pageWidthMm: 10, pageHeightMm: 10, components: [] }, ...plan.pages] };
    const pager = createCanvasPager(input, { dpr: 1, maxCanvasPixels: 2000 });
    try {
      expect(() => pager.attach(host)).toThrow(/maxCanvasPixels/);
      expect(host.textContent).toBe("current preview");
    } finally { pager.destroy(); }
    const selected = createCanvasPager(input, { end: 0, dpr: 1, maxCanvasPixels: 2000 });
    try { selected.attach(host); } finally { selected.destroy(); }
  });

  it("preflights only the requested range and reports original plan indexes in every Canvas output", async () => {
    const restore = stubCanvas();
    const page = { pageWidthMm: 80, pageHeightMm: 55, components: [] };
    const offscreen = vi.fn(() => [{ kind: "chart" as const, leftMm: 0, topMm: 0, widthMm: 20, heightMm: 20 }]);
    const input = { schemaVersion: "test", pages: [page, page, { ...page, get components() { return offscreen(); } }] };
    const options = { start: 1, end: 1, fidelity: "strict" } as const;
    try {
      expect(renderPlanToCanvas(input, options).canvases).toHaveLength(1);
      expect((await renderPlanToCanvasAsync(input, options)).canvases).toHaveLength(1);
      expect((await renderPlanToImages(input, options)).blobs).toHaveLength(1);
      expect(offscreen).not.toHaveBeenCalled();
      const selected = { ...options, start: 2, end: 2 };
      const diagnostic = { diagnostics: [expect.objectContaining({ code: "missing-image", pageIndex: 2 })] };
      expect(() => renderPlanToCanvas(input, selected)).toThrow(expect.objectContaining(diagnostic));
      await expect(renderPlanToCanvasAsync(input, selected)).rejects.toMatchObject(diagnostic);
      await expect(renderPlanToImages(input, selected)).rejects.toMatchObject(diagnostic);
      expect(renderPlanToCanvas(input, { start: 3, end: 2 }).canvases).toEqual([]);
    } finally { restore(); }
  });

  it("keeps every visible label, follows scrolling during paint and reuses overlapping slots", async () => {
    const restore = stubCanvas();
    const callbacks = new Map<number, FrameRequestCallback>();
    let sequence = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callbacks.set(++sequence, callback); return sequence; });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => { callbacks.delete(id); });
    const frame = async () => {
      const batch = [...callbacks];
      for (const [id, callback] of batch) {
        if (!callbacks.delete(id)) continue;
        callback(performance.now());
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    };
    const flush = async () => { for (let i = 0; i < 20 && callbacks.size; i++) await frame(); expect(callbacks.size).toBe(0); };
    const host = document.createElement("div");
    Object.defineProperty(host, "clientHeight", { value: 1200 });
    const page = { pageWidthMm: 80, pageHeightMm: 55, components: [] };
    const pager = createCanvasPager({ schemaVersion: "test", pages: Array.from({ length: 30 }, () => page) }, { start: 2, end: 26, pagesPerFrame: 2 });
    const indexes = () => [...host.querySelectorAll("canvas")].map(canvas => Number(canvas.dataset.canvasPage));
    try {
      pager.attach(host);
      await frame();
      await frame();
      const retained = host.querySelector('[data-canvas-page="3"]');
      expect(retained).not.toBeNull();
      host.scrollTop = 250;
      host.dispatchEvent(new Event("scroll"));
      await flush();
      expect(pager.window()).toEqual({ start: 2, end: 9 });
      expect(indexes()).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
      expect(host.querySelector('[data-canvas-page="3"]')).toBe(retained);
      host.scrollTop = 4500;
      host.dispatchEvent(new Event("scroll"));
      await flush();
      expect(indexes()).toEqual([20, 21, 22, 23, 24, 25, 26]);
    } finally { pager.destroy(); restore(); vi.unstubAllGlobals(); }
    expect(host.childElementCount).toBe(0);
  });
});

describe("cooperative asynchronous Canvas paint", () => {
  it.each(["png", "canvas"] as const)("keeps the original %s request when the host reuses options for a cancelled export", async format => {
    const restore = stubCanvas();
    const options = { signal: new AbortController().signal };
    const cancelled = new AbortController();
    cancelled.abort();
    try {
      const render = format === "png" ? renderPlanToImages : renderPlanToCanvasAsync;
      const pending = render({ schemaVersion: "test", pages: [{ pageWidthMm: 40, pageHeightMm: 40, components: [] }] }, options);
      options.signal = cancelled.signal;
      await expect(pending).resolves.toMatchObject({ diagnostics: [] });
    } finally { restore(); }
  });

  it.each(["png", "canvas"] as const)("cancels %s inside a dense nested grid and releases allocated bitmaps", async (format) => {
    const rows = 120, columns = 60;
    const controller = new AbortController(), allocated = new Set<HTMLCanvasElement>();
    let painted = 0, atAbort = 0, depth = 0;
    const context = {
      scale() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, rect() {}, clip() {},
      save() { depth++; }, restore() { depth--; },
      fillText(text: string) {
        if (text !== "value") return;
        if (++painted === 1) setTimeout(() => { atAbort = painted; controller.abort(); }, 0);
      }
    } as unknown as CanvasRenderingContext2D;
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      allocated.add(this); return context;
    });
    const encode = vi.spyOn(HTMLCanvasElement.prototype, "toBlob");
    const plan: RenderPlan = { schemaVersion: "dense", pages: [{ pageWidthMm: 300, pageHeightMm: 500, components: [{
      kind: "rect", leftMm: 0, topMm: 0, widthMm: 300, heightMm: 500,
      grid: { cells: [[{ text: "parent", children: [{ kind: "rect", leftMm: 0, topMm: 0, widthMm: 290, heightMm: 480,
        grid: { paddingMm: 0, cells: Array.from({ length: rows }, () => Array.from({ length: columns }, () => ({ text: "value", style: { fontSize: 4 } }))) } }] }]] }
    }] }] };
    if (format === "canvas") plan.pages.unshift({ pageWidthMm: 40, pageHeightMm: 40, components: [] });
    try {
      const render = format === "png" ? renderPlanToImages : renderPlanToCanvasAsync;
      await expect(render(plan, { dpr: 0.5, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
      expect(atAbort).toBeGreaterThan(0);
      expect(atAbort).toBeLessThan(rows * columns);
      expect(painted).toBe(atAbort);
      expect(depth).toBe(0);
      expect(allocated.size).toBe(format === "canvas" ? 2 : 1);
      expect([...allocated].every(canvas => canvas.width === 0 && canvas.height === 0)).toBe(true);
      expect(encode).not.toHaveBeenCalled();
    } finally { getContext.mockRestore(); encode.mockRestore(); }
  });

  it("has no timer-based painting overhead for small pages", async () => {
    const restore = stubCanvas(), timer = vi.spyOn(globalThis, "setTimeout");
    try {
      const { canvases } = await renderPlanToCanvasAsync({ schemaVersion: "small", pages: [{ pageWidthMm: 40, pageHeightMm: 40, components: [] }] }, { signal: new AbortController().signal });
      expect(canvases).toHaveLength(1);
      expect(timer).not.toHaveBeenCalled();
    } finally { restore(); timer.mockRestore(); }
  });
});


describe("Canvas 网格样式与内容区域", () => {
  it("继承组件字形和行高，cell显式字号单位/false覆盖，padding四边同源", () => {
    const calls: { text: string; font: string; color: string; x: number; y: number }[] = [];
    const context = {
      font: "", fillStyle: "", textAlign: "", textBaseline: "",
      scale: vi.fn(), fillRect: vi.fn(), save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(),
      fillText(text: string, x: number, y: number) {
        calls.push({ text, font: this.font, color: this.fillStyle, x, y });
      }
    };
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(context as unknown as CanvasRenderingContext2D);
    try {
      renderPlanToCanvas({ schemaVersion: "t", pages: [{ pageWidthMm: 100, pageHeightMm: 100, components: [{
        kind: "rect", leftMm: 10, topMm: 10, widthMm: 60, heightMm: 20,
        style: { fontSizePx: 24, bold: true, italic: true, fontFamily: "serif", lineHeight: 2,
          color: "#123456", verticalAlign: "top", borderTop: false, borderRight: false, borderBottom: false, borderLeft: false },
        grid: { paddingMm: 1.5, cells: [[{ text: "ALPHA\nBETA" }, {
          text: "OVERRIDE", style: { fontSize: 12, bold: false, italic: false, color: "#f00" }
        }]] }
      }] }] }, { dpr: 1 });
      expect(calls[0]).toMatchObject({ text: "ALPHA", font: "italic bold 24px serif", color: "#123456" });
      expect(calls[1]!.y - calls[0]!.y).toBeCloseTo(48);
      expect(calls[0]!.x).toBeCloseTo(11.5 * 96 / 25.4);
      expect(calls[0]!.y).toBeCloseTo(11.5 * 96 / 25.4 + 24 * 0.8);
      expect(calls.find((call) => call.text === "OVERRIDE")).toMatchObject({ font: "16px serif", color: "#f00" });
    } finally {
      getContext.mockRestore();
    }
  });

  it("draws dense subpixel thumbnails as compact structure while keeping exact export content", () => {
    const context = {
      scale: vi.fn(), fillRect: vi.fn(), save: vi.fn(), restore: vi.fn(), translate: vi.fn(),
      beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), clip: vi.fn(), rect: vi.fn(),
      fillText: vi.fn()
    };
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    const input: RenderPlan = { schemaVersion: "test", pages: [{ pageWidthMm: 1_000, pageHeightMm: 550, components: [
      { kind: "text", leftMm: 0, topMm: 0, widthMm: 1_000, heightMm: 50, text: "Steel delivery" },
      { kind: "rect", leftMm: 0, topMm: 50, widthMm: 1_000, heightMm: 500, grid: { cells: Array.from({ length: 100 }, (_, row) =>
        Array.from({ length: 50 }, (_, column) => ({ text: `${row}-${column}`, ...(row === 0 ? { style: { backgroundColor: "#225588" } } : {}) }))) } }
    ] }] };
    try {
      const thumb = renderPageThumbnail(input.pages[0]!, document);
      expect(thumb.width).toBe(116);
      expect(context.fillText.mock.calls.map(call => call[0])).toEqual(["Steel delivery"]);
      expect(context.clip).not.toHaveBeenCalled();
      expect(context.fillRect.mock.calls.length).toBeGreaterThan(1);
      expect(context.stroke).toHaveBeenCalledTimes(2);
      context.fillText.mockClear();
      renderPlanToCanvas(input, { dpr: 0.03 });
      expect(context.fillText).toHaveBeenCalledTimes(5001);
      expect(context.clip).toHaveBeenCalledTimes(5000);
    } finally { getContext.mockRestore(); }
  });
});
