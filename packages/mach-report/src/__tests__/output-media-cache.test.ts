// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { encode } from "fast-png";
import { createImageMediaInspector } from "../output/media";

function png(red: number): string {
  return `data:image/png;base64,${Buffer.from(encode({ width: 1, height: 1, channels: 3, data: new Uint8Array([red, 75, 125]) })).toString("base64")}`;
}

describe("bounded image source reuse", () => {
  it("does not normalize the complete payload again for a cached immutable source", () => {
    const source = png(25), inspect = createImageMediaInspector({ maxImages: 1 });
    const replace = vi.spyOn(String.prototype, "replace");
    let normalizations: number, cached: ReturnType<typeof inspect>;
    try {
      cached = inspect(source);
      for (let placement = 0; placement < 128; placement++) expect(inspect(source)).toBe(cached);
      expect(inspect([source.slice(0, 22), source.slice(22)].join(""))).toBe(cached);
      normalizations = replace.mock.contexts.filter(value => String(value) === source).length;
    } finally { replace.mockRestore(); }
    expect(normalizations).toBe(1);
  });

  it("shares MIME aliases without charging repeat placements against unique budgets", () => {
    const source = png(25), bytes = Buffer.from(source.split(",")[1]!, "base64").length;
    const inspect = createImageMediaInspector({ maxImages: 1, maxImageBytes: bytes, maxTotalImageBytes: bytes, maxImagePixels: 1, maxTotalImagePixels: 1 });
    const first = inspect(source.replace("image/png", "image/PNG"));
    expect(first.dataUrl).toBe(source);
    for (let placement = 0; placement < 32; placement++) {
      expect(inspect(source)).toBe(first);
      expect(inspect(source.replace("image/png", "image/PNG"))).toBe(first);
    }
    expect(() => inspect(png(26))).toThrow(/唯一图片数量/);
    expect(inspect(source)).toBe(first);
  });

  it("keeps byte and pixel failures uncached without corrupting previously accepted media", () => {
    const source = png(25), other = png(26), bytes = Buffer.from(source.split(",")[1]!, "base64").length;
    for (const limits of [{ maxTotalImageBytes: bytes }, { maxTotalImagePixels: 1 }]) {
      const inspect = createImageMediaInspector(limits), first = inspect(source);
      expect(() => inspect(other)).toThrow(/总字节或总像素/);
      expect(() => inspect(other)).toThrow(/总字节或总像素/);
      expect(inspect(source)).toBe(first);
    }
    const inspect = createImageMediaInspector();
    expect(() => inspect("data:image/png;base64,eA==")).toThrow(/PNG\/JPEG/);
    expect(() => inspect("data:image/png;base64,eA==")).toThrow(/PNG\/JPEG/);
    expect(inspect(source).width).toBe(1);
  });
});
