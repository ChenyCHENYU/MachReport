/* eslint-disable vue/one-component-per-file -- Isolated preview and designer fixtures exercise the same selected peer. */
// Copied beside the extracted package to exercise its actual selected Vue peer.
import assert from "node:assert/strict";
import { Window } from "happy-dom";

const window = new Window();
const globals = ["window", "document", "Node", "Element", "HTMLElement", "SVGElement", "HTMLInputElement", "HTMLTableElement", "HTMLCanvasElement", "HTMLSelectElement", "HTMLTextAreaElement", "MouseEvent", "KeyboardEvent", "Event", "PointerEvent", "FocusEvent", "localStorage", "MutationObserver", "ResizeObserver", "navigator"];
for (const key of globals) {
  if (key in window) Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
for (const key of ["requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle"]) {
  globalThis[key] = window[key].bind(window);
}
// Vue captures document at import time; initialize the DOM before either import.
const { createApp, h, nextTick, reactive, ref, version } = await import("vue");
const { ReportPreview, useMachReport } = await import("@agile-team/mach-report/vue");
const flags = reactive({ pending: false, stale: false, key: "v1" });
const report = useMachReport();
const errors = [];
let renders = 0, requests = 0;
const plan = { schemaVersion: "compat", pages: [{ pageWidthMm: 80, pageHeightMm: 55, components: [
  { kind: "text", leftMm: 2, topMm: 2, widthMm: 60, heightMm: 6, text: "Actual package client" }
] }] };
const fetcher = async () => { requests++; return plan; };
const toolbar = { exportFormats: ["html"] };
const app = createApp({
  render() {
    if (++renders > 40) throw Error("Inline refresh and observed handle state caused a render feedback loop");
    const { canPrint, loading, stale, diagnosticSummary } = report.state;
    return h("section", [
      h("button", { disabled: !canPrint }, `${loading}/${stale}/${diagnosticSummary?.total ?? 0}`),
      h(ReportPreview, { ref: report.ref, reportId: "sample", fetcher, toolbar, showPdfWindow: false,
        refresh: { retainPrevious: true, ...flags, retry: () => Promise.resolve() } })
    ]);
  }
});
app.config.errorHandler = error => errors.push(error);
app.config.warnHandler = message => errors.push(Error(message));
async function settled(assertion) {
  for (let i = 0; i < 60; i++) {
    await nextTick();
    assert.deepEqual(errors, []);
    if (assertion()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw Error("Client state did not settle");
}
try {
  app.mount(document.createElement("div"));
  await settled(() => report.state.canPrint);
  assert.equal(requests, 1);
  assert.ok(renders < 10, `Unnecessary initial rerenders: ${renders}`);
  assert.ok(report.state.diagnosticSummary);
  flags.pending = true;
  await settled(() => report.state.loading && !report.state.canPrint);
  flags.pending = false;
  await settled(() => !report.state.loading && report.state.canPrint);
  flags.stale = true;
  await settled(() => report.state.stale && !report.state.canPrint);
  flags.stale = false;
  await settled(() => !report.state.stale && report.state.canPrint);
  flags.key = "v2";
  await settled(() => requests === 2 && report.state.canPrint);
  assert.ok(renders < 30, `Refresh state caused excess rerenders: ${renders}`);
  console.log(`Actual package client mount OK: Vue ${version}, ${renders} renders, ${requests} queries; inline refresh, pending/stale/key, diagnostic summary`);
  const { createTableTemplate, defineReportTemplate } = await import("@agile-team/mach-report");
  const { ReportTemplateEditor } = await import("@agile-team/mach-report/designer");
  const documentValue = ref(defineReportTemplate({ id: "compat-editor", name: "Compatibility", template: createTableTemplate({
    columns: [{ field: "id", header: "ID", widthMm: 40 }]
  }) }));
  const datasets = { detail: [{ id: "0001" }] };
  let designerRenders = 0;
  const designer = ref();
  const editorHost = document.createElement("div");
  const editorApp = createApp({ render() {
    if (++designerRenders > 40) throw Error("Designer action feedback caused a render loop");
    return h(ReportTemplateEditor, { ref: designer, modelValue: documentValue.value, datasets, "onUpdate:modelValue": value => { documentValue.value = value; } });
  } });
  editorApp.config.errorHandler = app.config.errorHandler;
  editorApp.config.warnHandler = app.config.warnHandler;
  try {
    editorApp.mount(editorHost);
    const width = editorHost.querySelector('[data-mr-control="column-widthMm"]');
    assert.ok(width, "Actual designer has no column width control");
    const previous = width.value;
    width.value = String(Number(previous) + 3);
    width.dispatchEvent(new Event("change", { bubbles: true }));
    const undo = editorHost.querySelector('button[aria-label="撤销"]');
    const redo = editorHost.querySelector('button[aria-label="重做"]');
    await settled(() => undo?.title === "撤销列宽修改" && !undo.disabled);
    undo.click();
    await settled(() => width.value === previous && redo?.title === "重做列宽修改" && !redo.disabled);
    redo.click();
    await settled(() => width.value === String(Number(previous) + 3));
    const count = documentValue.value.template.pages[0].components.length;
    assert.equal(designer.value.insertComponent({ kind: "text", leftMm: 2, topMm: 40, widthMm: 40, heightMm: 6, text: "Prepared transaction" }), true);
    await settled(() => documentValue.value.template.pages[0].components.length === count + 1);
    const independent = documentValue.value;
    independent.name = "Host copy";
    undo.click();
    await settled(() => documentValue.value.template.pages[0].components.length === count);
    redo.click();
    await settled(() => documentValue.value.template.pages[0].components.length === count + 1);
    assert.equal(documentValue.value.name, "Compatibility");
    console.log(`Actual designer client OK: Vue ${version}, ${designerRenders} renders; column width, action descriptions, undo/redo, atomic insertion and independent host copy`);
  } finally { editorApp.unmount(); }
} finally {
  app.unmount();
  assert.equal(report.ready.value, false);
  await window.happyDOM.abort();
}
