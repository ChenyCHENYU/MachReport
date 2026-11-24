import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

test("多图模板长会话保持历史预算、保存修订和卸载清理", async ({ page }, info) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://localhost:8610"); await expect(page.getByText("产品出库单")).toBeVisible();
  const result = await page.evaluate(async ({ coreUrl, designerUrl }) => {
    const source = await fetch("/src/main.ts").then(response => response.text());
    const vueUrl = source.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    if (!vueUrl) throw new Error("Missing shared Vue runtime");
    const { createApp, h, nextTick, ref } = await import(vueUrl) as typeof import("vue");
    const { defineReportTemplate, createTableTemplate } = await import(coreUrl) as typeof import("../packages/mach-report/src/index");
    const { ReportTemplateEditor } = await import(designerUrl) as typeof import("../packages/mach-report/src/designer");
    const frames = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const columns = Array.from({ length: 160 }, (_, i) => ({ field: `c${i}`, header: `指标 ${i}`, widthMm: 18 }));
    const template = createTableTemplate({ columns, layout: "wide" });
    template.pages[0]!.components[0]!.topMm = 90;
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d")!, pixels = context.createImageData(64, 64);
    let seed = 719;
    const images = Array.from({ length: 24 }, () => {
      for (let i = 0; i < pixels.data.length; i += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        pixels.data.set([seed & 255, seed >>> 8 & 255, seed >>> 16 & 255, 255], i);
      }
      context.putImageData(pixels, 0, 0);
      return canvas.toDataURL();
    });
    for (let p = 0; p < 4; p++) {
      if (p) template.pages.push({ widthMm: 210, heightMm: 297, components: [] });
      for (let i = 0; i < 6; i++) template.pages[p]!.components.push({ kind: "image", nid: `image-${p}-${i}`, imageData: images[p * 6 + i],
        leftMm: 4 + i % 3 * 34, topMm: 5 + Math.floor(i / 3) * 34, widthMm: 25, heightMm: 25 });
    }
    const original = defineReportTemplate({ id: "long-session", name: "Original", revision: "R1", template });
    const originalJSON = JSON.stringify(original), model = ref(original), editor = ref<import("../packages/mach-report/src/designer").TemplateEditorController>();
    const datasets = { detail: [Object.fromEntries(columns.map((column, i) => [column.field, i]))] };
    const NativeObserver = window.ResizeObserver, observers = new Set<ResizeObserver>();
    let observersCreated = 0;
    window.ResizeObserver = class extends NativeObserver {
      constructor(callback: ResizeObserverCallback) { super(callback); observers.add(this); observersCreated++; }
      disconnect() { observers.delete(this); super.disconnect(); }
    };
    const target = document.createElement("section"); target.id = "long-session";
    target.style.cssText = "position:fixed;inset:12px;z-index:99999;background:white"; document.body.append(target);
    let saved = 0, mounted = false;
    const app = createApp({ render: () => h(ReportTemplateEditor, { ref: editor, modelValue: model.value, showSave: false,
      datasets,
      save: async value => { saved++; return { ...value, revision: "R2" }; },
      "onUpdate:modelValue": value => { model.value = value; } }) });
    const samples: number[] = [], longTasks: number[] = [];
    const monitor = typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes.includes("longtask")
      ? new PerformanceObserver(list => longTasks.push(...list.getEntries().map(entry => entry.duration))) : undefined;
    try {
      app.mount(target); mounted = true; await nextTick(); await frames();
      const layout = [...target.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent?.trim() === "模板");
      if (!layout) throw new Error("Missing template tab"); layout.click(); await nextTick();
      const name = target.querySelector<HTMLInputElement>('[data-mr-control="document-name"]');
      const description = target.querySelector<HTMLTextAreaElement>('[data-mr-control="document-description"]');
      if (!name || !description || !editor.value) throw new Error("Missing live template properties");
      monitor?.observe({ type: "longtask" });
      for (let i = 0; i < 160; i++) {
        const started = performance.now(), input = i % 2 ? description : name;
        input.value = `${i % 2 ? "Note" : "Name"} ${i}`; input.dispatchEvent(new Event("input", { bubbles: true }));
        await nextTick(); await frames(); samples.push(performance.now() - started);
      }
      const beforeSave = JSON.stringify(model.value);
      await editor.value.save(); await nextTick(); await frames();
      const latest = JSON.stringify(model.value);
      let undos = 0, redos = 0;
      while (editor.value.canUndo && undos < 101) { editor.value.undo?.(); undos++; await nextTick(); }
      const afterUndo = JSON.stringify(model.value), revisionAfterUndo = model.value.revision;
      const retainedStart = { name: model.value.name, description: model.value.description };
      while (editor.value.canRedo && redos < 101) { editor.value.redo?.(); redos++; await nextTick(); }
      await frames();
      const restored = JSON.stringify(model.value) === latest;
      const actualImages = model.value.template.pages.flatMap(p => p.components.filter(c => c.kind === "image").map(c => c.imageData));
      const dataPreserved = JSON.stringify(actualImages) === JSON.stringify(images);
      const originalUnchanged = JSON.stringify(original) === originalJSON;
      const imageCount = model.value.template.pages.reduce((n, p) => n + p.components.filter(c => c.kind === "image").length, 0);
      app.unmount(); mounted = false; await nextTick(); await frames();
      const observersAfterUnmount = observers.size, emptyAfterUnmount = target.childElementCount === 0;
      const stableAfterUnmount = JSON.stringify(model.value); await new Promise(resolve => setTimeout(resolve, 30));
      return { edits: samples.length, templateBytes: new TextEncoder().encode(latest).length, imageCount, uniqueImages: new Set(images).size, columns: columns.length, saved,
        revision: model.value.revision, revisionAfterUndo, retainedStart, undos, redos, changedByUndo: afterUndo !== latest, restored, dataPreserved, originalUnchanged,
        saveChangedOnlyRevision: JSON.stringify({ ...JSON.parse(beforeSave), revision: "R2" }) === latest,
        observersCreated, observersAfterUnmount, emptyAfterUnmount, noLateUpdates: JSON.stringify(model.value) === stableAfterUnmount,
        samplesMs: samples, longTasksMs: longTasks, timingPolicy: "informational; real mounted UI commits and frames, not a generic latency guarantee" };
    } finally { monitor?.disconnect(); if (mounted) app.unmount(); target.remove(); window.ResizeObserver = NativeObserver; }
  }, { coreUrl: `/@fs${fileURLToPath(new URL("../packages/mach-report/src/index.ts", import.meta.url))}`, designerUrl: `/@fs${fileURLToPath(new URL("../packages/mach-report/src/designer.ts", import.meta.url))}` });
  expect(result.edits).toBe(160); expect(result.templateBytes).toBeGreaterThan(100_000);
  expect(result.imageCount).toBe(24); expect(result.columns).toBe(160);
  expect(result.uniqueImages).toBe(24);
  expect(result.saved).toBe(1); expect(result.revision).toBe("R2"); expect(result.revisionAfterUndo).toBe("R2");
  // This fixture fits the byte budget, so rolling pruning must retain all 100
  // frames (99 reversible transitions), even after the first 100 edits.
  expect(result.undos).toBe(99); expect(result.redos).toBe(result.undos);
  expect(result.retainedStart).toEqual({ name: "Name 60", description: "Note 59" });
  expect(result.changedByUndo).toBe(true); expect(result.restored).toBe(true); expect(result.dataPreserved).toBe(true);
  expect(result.originalUnchanged).toBe(true); expect(result.saveChangedOnlyRevision).toBe(true);
  expect(result.observersCreated).toBeGreaterThan(0); expect(result.observersAfterUnmount).toBe(0);
  expect(result.emptyAfterUnmount).toBe(true); expect(result.noLateUpdates).toBe(true);
  expect(errors).toEqual([]);
  const sorted = [...result.samplesMs].sort((a, b) => a - b);
  console.log("[perf] designer-session", JSON.stringify({ edits: result.edits, templateBytes: result.templateBytes, uniqueImages: result.uniqueImages,
    undos: result.undos, redos: result.redos, medianMs: sorted[Math.floor(sorted.length / 2)], p95Ms: sorted[Math.ceil(sorted.length * .95) - 1],
    observedLongTasks: result.longTasksMs.length, observersAfterUnmount: result.observersAfterUnmount, timingPolicy: result.timingPolicy }));
  await info.attach("designer-long-session.json", { body: JSON.stringify(result, null, 2), contentType: "application/json" });
});
