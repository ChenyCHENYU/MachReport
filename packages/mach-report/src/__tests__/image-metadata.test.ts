// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createImageMediaInspector, ImageMediaError, inspectImageMediaMetadata } from "../output/media";
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4XmNQTX79HwAElwJz6kLp8wAAAABJRU5ErkJggg==";
// Same locally generated one-pixel Pillow JPEG as the existing output fixture.
const JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDmqKKK+sPnj//Z";
function metadata(data: string) {
  const full = createImageMediaInspector()(data), lite = inspectImageMediaMetadata(data);
  expect(lite.dataUrl === full.dataUrl).toBe(true);
  expect({ extension: lite.extension, width: lite.width, height: lite.height, byteLength: lite.byteLength }).toEqual({ extension: full.extension, width: full.width, height: full.height, byteLength: full.bytes.byteLength });
  return lite;
}
function rejected(run: () => unknown) {
  try { run(); } catch (error) {
    expect(error).toBeInstanceOf(ImageMediaError);
    const issue = error as ImageMediaError;
    return { name: issue.name, code: issue.code, message: issue.message };
  }
  throw new Error("Expected invalid image data");
}
function sameFailure(source: string) {
  const full = rejected(() => createImageMediaInspector()(source));
  expect(rejected(() => inspectImageMediaMetadata(source))).toEqual(full);
  return full;
}
function changePng(change: (bytes: Buffer) => void): string {
  const bytes = Buffer.from(PNG.split(",")[1]!, "base64"); change(bytes);
  return `data:image/png;base64,${bytes.toString("base64")}`;
}
describe("private image metadata inspection parity", () => {
  it("retains canonical MIME, exact source bytes and dimensions without returning binary payloads", () => {
    for (const source of [PNG, PNG.replace("image/png", "image/PNG"), JPEG, JPEG.replace("image/jpeg", "image/JPG")]) {
      expect(Object.keys(metadata(source)).sort()).toEqual(["byteLength", "dataUrl", "extension", "height", "width"]);
    }
  });
  it("keeps full JPEG inspection including large APP segments before the frame header", () => {
    const bytes = Buffer.from(JPEG.split(",")[1]!, "base64"), app = Buffer.alloc(65_537);
    app.set([0xff, 0xe1, 0xff, 0xff]);
    const encoded = Buffer.concat([bytes.subarray(0, 2), app, bytes.subarray(2)]).toString("base64");
    const source = `data:image/jpeg;base64,${encoded}`, native = atob.bind(globalThis);
    const decode = vi.spyOn(globalThis, "atob").mockImplementation(value => native(value));
    try {
      expect(inspectImageMediaMetadata(source)).toMatchObject({ extension: "jpeg", width: 1, height: 1, byteLength: bytes.length + app.length });
      expect(decode).toHaveBeenCalledExactlyOnceWith(encoded);
    } finally { decode.mockRestore(); }
    metadata(source);
  });
  it("rejects every truncated PNG header before 33 bytes with the same error", () => {
    const bytes = Buffer.from(PNG.split(",")[1]!, "base64");
    for (let size = 0; size < 33; size++) sameFailure(`data:image/png;base64,${bytes.subarray(0, size).toString("base64")}`);
  });
  it.each(["", "https://example.test/logo.png", PNG + "A", PNG + "=", PNG.slice(0, -6) + "$" + PNG.slice(-5), PNG.replace("base64,", "base64, "), PNG.replace("image/png", "image/webp"), JPEG.replace("image/jpeg", "image/png"), PNG.replace("image/png", "image/jpeg")])("preserves rejection and error priority for malformed source %#", source => { sameFailure(source); });
  it("preserves PNG signature, first IHDR, positive dimensions and exact pixel/dimension limits", () => {
    for (const source of [
      changePng(bytes => { bytes[0] = 0; }),
      changePng(bytes => bytes.writeUInt32BE(12, 8)),
      changePng(bytes => bytes.write("IDAT", 12, "ascii")),
      changePng(bytes => bytes.writeUInt32BE(0, 16)),
      changePng(bytes => bytes.writeUInt32BE(0, 20)),
      changePng(bytes => bytes.writeUInt32BE(16_385, 16)),
      changePng(bytes => { bytes.writeUInt32BE(4_000, 16); bytes.writeUInt32BE(4_001, 20); }),
    ]) sameFailure(source);
    // Header inspection shares the prior semantics; CRC/pixel decoding belongs to
    // the renderer. These legal metadata boundaries must not become smaller.
    metadata(changePng(bytes => { bytes.writeUInt32BE(4_000, 16); bytes.writeUInt32BE(4_000, 20); }));
    metadata(changePng(bytes => { bytes.writeUInt32BE(16_384, 16); bytes.writeUInt32BE(1, 20); }));
  });
  it("counts actual bytes including padding and keeps byte-budget errors ahead of bad PNG headers", () => {
    const maximum = 16 * 1024 * 1024, characters = Math.ceil(maximum / 3) * 4;
    const unpadded = "A".repeat(characters);
    expect(sameFailure(`data:image/png;base64,${unpadded}`)).toMatchObject({ code: "image-budget-exceeded" });
    expect(sameFailure(`data:image/png;base64,${unpadded.slice(0, -2)}==`)).toMatchObject({ code: "invalid-image-data" });
    expect(sameFailure(`data:image/png;base64,${unpadded}$$$$${"A".repeat(64)}`)).toMatchObject({ code: "image-budget-exceeded" });
  });
});
