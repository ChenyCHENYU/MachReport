import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import type { ReportTemplateDocument } from "../packages/mach-report/src/index";
import { imageGallery } from "../packages/mach-report/src/designer/__tests__/image-gallery-fixture";
type GalleryWindow = Window & { __galleryWork: { read(): { images: number; sourceBytes: number[]; decodedCharacters: number[] }; dispose(): void } };
test("多张合法大图切换只解码PNG头，元数据编辑不重查当前图片", async ({ page }, info) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://localhost:8610"); await expect(page.getByText("产品出库单")).toBeVisible();
  await page.evaluate(async component => {
    const main = await fetch("/src/main.ts").then(response => response.text());
    const runtime = main.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    if (!runtime) throw new Error("Missing shared Vue runtime");
    const { createApp, h, ref } = await import(runtime) as typeof import("vue");
    const { default: CanvasImageInspector } = await import(component) as typeof import("../packages/mach-report/src/designer/CanvasImageInspector.vue");
    const sources = Array.from({ length: 6 }, (_, index) => {
      const canvas = document.createElement("canvas"); canvas.width = 640; canvas.height = 640;
      const context = canvas.getContext("2d")!, pixels = context.createImageData(640, 640);
      let state = 0x5f3759df ^ index;
      for (let offset = 0; offset < pixels.data.length; offset += 4) {
        for (let channel = 0; channel < 3; channel++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; pixels.data[offset + channel] = state & 255; }
        pixels.data[offset + 3] = 255;
      }
      context.putImageData(pixels, 0, 0); return canvas.toDataURL();
    });
    const sourceBytes = sources.map(source => { const encoded = source.split(",")[1]!; return encoded.length / 4 * 3 - (encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0); });
    const target = document.createElement("section"); target.id = "gallery-work"; target.style.cssText = "position:fixed;inset:12px;z-index:99999;background:white;padding:20px;overflow:auto"; document.body.append(target);
    const selected = ref(0), metadata = ref(0), decodedCharacters: number[] = [], saved = window.atob;
    const decode = (source: string) => { decodedCharacters.push(source.length); return saved.call(window, source); };
    window.atob = decode;
    const app = createApp({ render: () => h("div", { style: "width:310px" }, [
      h("nav", sources.map((_source, index) => h("button", { onClick: () => { selected.value = index; } }, `图片 ${index + 1}`))),
      h("button", { onClick: () => { metadata.value++; } }, "更新位置"),
      h(CanvasImageInspector, { key: selected.value, component: { kind: "image", leftMm: metadata.value, topMm: 0, widthMm: 20, heightMm: 10, imageData: sources[selected.value], meta: { title: `Position ${metadata.value}` } } }),
    ]) });
    app.mount(target);
    (window as GalleryWindow).__galleryWork = { read: () => ({ images: sources.length, sourceBytes, decodedCharacters: [...decodedCharacters] }), dispose() { app.unmount(); sources.length = 0; if (window.atob === decode) window.atob = saved; target.remove(); } };
  }, `/@fs${fileURLToPath(new URL("../packages/mach-report/src/designer/CanvasImageInspector.vue", import.meta.url))}`);
  const root = page.locator("#gallery-work"), thumb = root.locator(".mr-image-thumbnail img");
  try {
    await expect.poll(() => thumb.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(640);
    const initial = await page.evaluate(() => (window as GalleryWindow).__galleryWork.read());
    expect(initial.sourceBytes.every(size => size > 1_000_000 && size < 4 * 1024 * 1024)).toBe(true);
    expect(initial.decodedCharacters).toHaveLength(1);
    for (let step = 0; step < 12; step++) await root.getByRole("button", { name: "更新位置", exact: true }).click();
    expect((await page.evaluate(() => (window as GalleryWindow).__galleryWork.read())).decodedCharacters).toHaveLength(1);
    for (let turn = 0; turn < 2; turn++) for (let index = 0; index < 6; index++) {
      await root.getByRole("button", { name: `图片 ${index + 1}`, exact: true }).click();
      await expect.poll(() => thumb.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(640);
      await expect(root.locator(".mr-image-information")).toContainText("PNG · 640 × 640 px");
      await expect(root.locator("textarea")).toHaveCount(0);
    }
    const result = await page.evaluate(() => (window as GalleryWindow).__galleryWork.read());
    expect(result.decodedCharacters).toHaveLength(12); expect(Math.max(...result.decodedCharacters)).toBeLessThanOrEqual(44);
    await info.attach("image-gallery-work.json", { body: JSON.stringify(result, null, 2), contentType: "application/json" });
    expect(errors).toEqual([]);
  } finally { await page.evaluate(() => (window as GalleryWindow).__galleryWork.dispose()); }
});

type PublicGalleryWindow = Window & { __publicGallery: {
  state(): { saved: number; description?: string; revision?: string; columns: number; pages: number; sourceURLsPreserved: boolean; savedSourceURLsPreserved: boolean };
  metrics(): { initialCharacters: number; finalCharacters: number; synchronousMountMs: number; metadataEventMs: number; saveActionMs: number; canUndo?: boolean };
  markEdit(): void; markSave(): void; dispose(): void;
} };
test("公共设计器承载六张大图与160列，目录、元数据保存和卸载保留完整来源", async ({ page }, info) => {
  const assets = imageGallery(), sources = assets.map(asset => asset.source), bytes = assets.map(asset => asset.bytes);
  expect(bytes.every(size => size > 1_000_000 && size < 4 * 1024 * 1024)).toBe(true);
  expect(bytes.reduce((sum, size) => sum + size, 0)).toBeLessThan(32 * 1024 * 1024);
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://localhost:8610"); await expect(page.getByText("产品出库单")).toBeVisible();
  await page.evaluate(async ({ sources, core, designer }) => {
    const main = await fetch("/src/main.ts").then(response => response.text());
    const runtime = main.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    if (!runtime) throw new Error("Missing shared Vue runtime");
    const { createApp, h, ref } = await import(runtime) as typeof import("vue");
    const { defineReportTemplate, createTableTemplate, serializeReportTemplate } = await import(core) as typeof import("../packages/mach-report/src/index");
    const { ReportTemplateEditor } = await import(designer) as typeof import("../packages/mach-report/src/designer");
    const columns = Array.from({ length: 160 }, (_, index) => ({ field: `m${index}`, header: `指标${index + 1}`, widthMm: 20 }));
    const table = createTableTemplate({ layout: "wide", columns });
    const imagePages = Array.from({ length: 2 }, (_, page) => ({ widthMm: 210, heightMm: 150, meta: { title: `图片版面 ${page + 1}` }, components: sources.slice(page * 3, page * 3 + 3).map((imageData, index) => ({ kind: "image" as const, nid: `photo-${page}-${index}`, leftMm: 12 + index * 64, topMm: 12, widthMm: 58, heightMm: 60, imageData })) }));
    const value = ref<ReportTemplateDocument | undefined>(defineReportTemplate({ id: "large-public-gallery", name: "多图宽表", revision: "source-1", template: { ...table, pages: [...imagePages, ...table.pages] } }));
    const initialCharacters = serializeReportTemplate(value.value!).length;
    if (initialCharacters > 10_000_000) throw new Error(`Fixture exceeds unchanged template character cap: ${initialCharacters}`);
    const target = document.createElement("section"); target.id = "public-large-gallery"; target.style.cssText = "position:fixed;inset:12px;z-index:99999;background:white;overflow:hidden"; document.body.append(target);
    const editor = ref<InstanceType<typeof ReportTemplateEditor>>();
    let saved: ReportTemplateDocument | undefined, saves = 0, editStarted = 0, saveStarted = 0, metadataEventMs = 0, saveActionMs = 0;
    const datasets = { detail: [Object.fromEntries(columns.map((column, index) => [column.field, index]))] };
    async function saveDocument(document: ReportTemplateDocument) { saved = document; saves++; return { ...document, revision: "saved-2" }; }
    function updateDocument(document: ReportTemplateDocument): void { value.value = document; if (editStarted) { metadataEventMs = performance.now() - editStarted; editStarted = 0; } }
    function savedDocument(document: ReportTemplateDocument): void { value.value = document; saveActionMs = performance.now() - saveStarted; }
    function intact(document: ReportTemplateDocument | undefined): boolean {
      if (!document) return false;
      const images: string[] = [];
      for (const page of document.template.pages) for (const component of page.components) if (component.kind === "image") images.push(component.imageData ?? "");
      return images.length === sources.length && images.every((source, index) => source === sources[index]);
    }
    const renderEditor = () => h(ReportTemplateEditor, { ref: editor, modelValue: value.value!, mode: "design", datasets, save: saveDocument, "onUpdate:modelValue": updateDocument, onSaved: savedDocument });
    const app = createApp(renderEditor);
    const start = performance.now(); app.mount(target); const synchronousMountMs = performance.now() - start;
    (window as PublicGalleryWindow).__publicGallery = {
      state: () => ({ saved: saves, description: value.value?.description, revision: value.value?.revision, pages: value.value?.template.pages.length ?? 0, columns: value.value?.template.pages.flatMap(page => page.components).reduce((sum, component) => sum + (component.kind === "list" ? component.columns.length : 0), 0) ?? 0, sourceURLsPreserved: intact(value.value), savedSourceURLsPreserved: intact(saved) }),
      metrics: () => ({ initialCharacters, finalCharacters: serializeReportTemplate(value.value!).length, synchronousMountMs, metadataEventMs, saveActionMs, canUndo: editor.value?.canUndo }),
      markEdit() { editStarted = performance.now(); }, markSave() { saveStarted = performance.now(); },
      dispose() { app.unmount(); value.value = undefined; saved = undefined; sources.length = 0; target.remove(); },
    };
  }, { sources, core: `/@fs${fileURLToPath(new URL("../packages/mach-report/src/index.ts", import.meta.url))}`, designer: `/@fs${fileURLToPath(new URL("../packages/mach-report/src/designer.ts", import.meta.url))}` });
  const root = page.locator("#public-large-gallery");
  try {
    await root.getByRole("tab", { name: "组件", exact: true }).click();
    const pagePicker = root.getByRole("combobox", { name: /^页/ }), directory = root.getByRole("combobox", { name: /^组件目录/ });
    for (let pageIndex = 0; pageIndex < 2; pageIndex++) {
      await pagePicker.selectOption(String(pageIndex));
      for (let component = 0; component < 3; component++) {
        await directory.selectOption(String(component));
        await expect.poll(() => root.locator(".mr-image-thumbnail img").evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(640);
        await expect(root.locator(".mr-image-information")).toContainText("PNG · 640 × 640 px");
        await expect(root.locator(".mr-image-source textarea")).toHaveCount(0);
      }
    }
    await pagePicker.selectOption("2");
    const listIndex = await directory.locator("option").evaluateAll(options => options.find(option => option.textContent?.includes("明细表"))?.getAttribute("value"));
    // Table templates retain their complete field count in the bounded directory.
    if (listIndex === null || listIndex === undefined) throw new Error("Missing list component directory target");
    await directory.selectOption(listIndex);
    await root.locator(".mr-designer-field-trigger").click();
    await expect(root.locator(".mr-designer-column-row")).toHaveCount(100);
    await expect(root.locator(".mr-designer-directory-entry b")).toHaveText("160");
    await root.getByRole("button", { name: "关闭字段目录", exact: true }).click();
    await root.getByRole("tab", { name: "模板", exact: true }).click();
    await page.evaluate(() => (window as PublicGalleryWindow).__publicGallery.markEdit());
    await root.locator('[data-mr-control="document-description"]').fill("多图宽表检验");
    await expect.poll(() => page.evaluate(() => (window as PublicGalleryWindow).__publicGallery.state().description)).toBe("多图宽表检验");
    const afterEdit = await page.evaluate(() => (window as PublicGalleryWindow).__publicGallery.metrics());
    expect(afterEdit.initialCharacters * 2).toBeGreaterThan(16 * 1024 * 1024);
    expect(afterEdit.canUndo).toBe(false); // The current frame alone exceeds the unchanged history budget.
    const save = root.getByRole("button", { name: "保存草稿", exact: true }); await expect(save).toBeEnabled();
    await page.evaluate(() => (window as PublicGalleryWindow).__publicGallery.markSave()); await save.click();
    await expect.poll(() => page.evaluate(() => (window as PublicGalleryWindow).__publicGallery.state().revision)).toBe("saved-2");
    const state = await page.evaluate(() => (window as PublicGalleryWindow).__publicGallery.state());
    expect(state).toMatchObject({ saved: 1, pages: 3, columns: 160, sourceURLsPreserved: true, savedSourceURLsPreserved: true });
    const metrics = await page.evaluate(() => (window as PublicGalleryWindow).__publicGallery.metrics());
    expect(metrics.initialCharacters).toBeLessThanOrEqual(10_000_000); expect(metrics.finalCharacters).toBeLessThanOrEqual(10_000_000);
    console.log("[perf] public-large-gallery", JSON.stringify({ images: 6, imageBytes: bytes, ...state, ...metrics, canUndoAfterEdit: afterEdit.canUndo }));
    await info.attach("public-large-gallery.json", { body: JSON.stringify({ images: 6, imageBytes: bytes, ...state, ...metrics, timingPolicy: "informational; synchronous mount and metadata/save events exclude generation/transport and are not whole-editor latency guarantees; undo follows existing 16MiB history budget" }, null, 2), contentType: "application/json" });
    expect(errors).toEqual([]);
  } finally { await page.evaluate(() => (window as PublicGalleryWindow).__publicGallery.dispose()); }
  await expect(root).toHaveCount(0); expect(errors).toEqual([]);
});
