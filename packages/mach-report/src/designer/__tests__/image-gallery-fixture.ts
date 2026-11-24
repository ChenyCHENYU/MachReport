import { decode, encode } from "fast-png";
/** Deterministic, incompressible synthetic photographs; no business assets or network. */
export function imageGallery(count = 6, width = 640, height = 640) {
  return Array.from({ length: count }, (_, index) => {
    let state = 0x5f3759df ^ index;
    const pixels = new Uint8Array(width * height * 3);
    for (let position = 0; position < pixels.length; position++) {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      pixels[position] = state & 255;
    }
    const encoded = encode({ width, height, channels: 3, data: pixels });
    const checked = decode(encoded, { checkCrc: true });
    if (checked.width !== width || checked.height !== height || checked.data.length !== pixels.length) throw new Error("Invalid gallery fixture");
    return { source: `data:image/png;base64,${Buffer.from(encoded).toString("base64")}`, bytes: encoded.byteLength, width, height };
  });
}
