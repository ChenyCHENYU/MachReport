import { mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlanComponent } from "../../index";
import CanvasImageInspector from "../CanvasImageInspector.vue";
import { imageGallery } from "./image-gallery-fixture";
const gallery = imageGallery();
const wrappers: VueWrapper[] = [];
afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()); vi.restoreAllMocks(); });
const image = (source: string): PlanComponent => ({ kind: "image", leftMm: 0, topMm: 0, widthMm: 20, heightMm: 10, imageData: source });
function inspector(source: string) { const wrapper = mount(CanvasImageInspector, { props: { component: image(source) } }); wrappers.push(wrapper); return wrapper; }
function observeDecoding() {
  const original = atob.bind(globalThis), lengths: number[] = [];
  vi.spyOn(globalThis, "atob").mockImplementation(value => { lengths.push(value.length); return original(value); });
  return lengths;
}
describe("large gallery inspector work", () => {
  it("does not reinspect a current large image while document metadata or geometry changes", async () => {
    const lengths = observeDecoding(), wrapper = inspector(gallery[0]!.source);
    expect(lengths).toHaveLength(1);
    for (let index = 0; index < 12; index++) await wrapper.setProps({ component: { ...image(gallery[0]!.source), leftMm: index, meta: { title: `Position ${index}` } } });
    expect(lengths).toHaveLength(1); expect(wrapper.find("textarea").exists()).toBe(false);
    expect(wrapper.get(".mr-image-information").text()).toContain("PNG · 640 × 640 px");
  });
  it("inspects valid multi-image dimensions without decoding complete PNG payloads on every selection", () => {
    expect(gallery.every(item => item.bytes > 1_000_000 && item.bytes < 4 * 1024 * 1024)).toBe(true);
    const lengths = observeDecoding(), sources: boolean[] = [];
    for (let turn = 0; turn < 2; turn++) for (const asset of gallery) {
      const wrapper = inspector(asset.source);
      sources.push(wrapper.get(".mr-image-thumbnail img").attributes("src") === asset.source);
      expect(wrapper.get(".mr-image-information").text()).toContain("PNG · 640 × 640 px");
      expect(wrapper.find("textarea").exists()).toBe(false);
      wrapper.unmount(); wrappers.splice(wrappers.indexOf(wrapper), 1);
    }
    expect(sources.every(Boolean)).toBe(true); expect(lengths).toHaveLength(12);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(44);
  });
  it("still rejects malformed base64 anywhere in a large source and excessive declared dimensions", () => {
    const lengths = observeDecoding(), source = gallery[0]!.source;
    const malformed = inspector(source.slice(0, -6) + "$" + source.slice(-5));
    expect(malformed.find("img").exists()).toBe(false);
    const bytes = Uint8Array.from(Buffer.from(source.split(",")[1]!, "base64"));
    new DataView(bytes.buffer).setUint32(16, 16_385);
    const oversized = inspector(`data:image/png;base64,${Buffer.from(bytes).toString("base64")}`);
    expect(oversized.find("img").exists()).toBe(false);
    expect(Math.max(0, ...lengths)).toBeLessThanOrEqual(44);
  });
});
