<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import type { RenderPlan } from "../schema/render-plan";
import type { ReportDocumentManifest } from "../server/document-store";
import type { ReportDocumentSource } from "../server/document-source";
import type { ReportRuntimeExportResult } from "../server/types";
import { assertReportExportResult } from "../server/execution-result";
import { assertOutputActive, waitForOutput } from "../output/progress";
import ReportPreview from "./ReportPreview.vue";
import ReportPagination from "./ReportPagination.vue";
import ReportExportMenu from "./ReportExportMenu.vue";
import { resolveConfig, themeToCssVars, useMachReportConfig, type MachReportMessages } from "./config";
import { DEFAULT_DOCUMENT_MESSAGES } from "./document-messages";
import { createDocumentWindowReader } from "./document-window";
import { keyboardPageTarget } from "./page-shortcuts";
import { cloneReportSnapshot } from "./snapshot";
import { MachReportError } from "./errors";

const props = withDefaults(defineProps<{ source: ReportDocumentSource; height?: string; messages?: Partial<MachReportMessages>; preset?: string }>(), { height: "100vh", messages: undefined, preset: undefined });
const emit = defineEmits<{ (event: "loaded", manifest: Readonly<ReportDocumentManifest>): void; (event: "error", message: string): void; (event: "exported", result: ReportRuntimeExportResult): void }>();
const config = useMachReportConfig();
const resolved = computed(() => resolveConfig(config.value, props.preset));
const messages = computed(() => ({ ...DEFAULT_DOCUMENT_MESSAGES, ...resolved.value.messages, ...props.messages }));
const manifest = shallowRef<ReportDocumentManifest>(), plan = shallowRef<RenderPlan>();
const currentPage = ref(1), loading = ref(false), exporting = ref(false), error = ref(""), stale = ref(false);
const failedPage = ref<number>();
const shell = ref<HTMLElement>(), documentAction = ref<HTMLButtonElement>(), retryAction = ref<HTMLButtonElement>();
let reader = createDocumentWindowReader(props.source), sequence = 0, mounted = false, loadController: AbortController | undefined, exportController: AbortController | undefined;
const fetcher = async () => cloneReportSnapshot(plan.value!);
const reportKey = ref("");
const busy = computed(() => loading.value || exporting.value);
const canExport = computed(() => !!props.source.export && manifest.value?.state === "complete" && manifest.value.pageCount > 0 && !stale.value);
const retryLabel = computed(() => (messages.value.documentRetryPage ?? DEFAULT_DOCUMENT_MESSAGES.documentRetryPage).replace("{page}", String(failedPage.value)));
const status = computed(() => {
  if (loading.value) return messages.value.documentLoading;
  const value = manifest.value; if (!value) return "";
  const text = value.state === "building" ? messages.value.documentBuilding : value.state === "failed" ? messages.value.documentFailed : messages.value.documentComplete;
  return text.replace("{pages}", String(value.pageCount));
});
function reportError(cause: unknown, page?: number): void {
  failedPage.value = page;
  error.value = cause instanceof Error ? cause.message : String(cause);
  emit("error", error.value);
}
function cancel(): void { sequence++; loadController?.abort(); exportController?.abort(); loadController = undefined; exportController = undefined; loading.value = false; exporting.value = false; }
function navigate(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  if (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=menu]")) return;
  const pageCount = manifest.value?.pageCount ?? 0;
  if (busy.value || pageCount <= 1) return;
  const requested = keyboardPageTarget(event.key, currentPage.value, pageCount);
  if (requested === undefined) return;
  event.preventDefault(); event.stopPropagation(); void gotoPage(requested);
}
function actOnDocument(): void {
  if (busy.value) cancel();
  else void reload();
}
async function retryPage(): Promise<void> {
  const page = failedPage.value;
  if (page === undefined) return;
  const anchor = documentAction.value;
  const restoreFocus = anchor && retryAction.value?.matches(":focus");
  if (restoreFocus) anchor.focus({ preventScroll: true });
  const request = gotoPage(page);
  const retrySequence = sequence;
  await request;
  await nextTick();
  if (!restoreFocus || retrySequence !== sequence || !anchor.matches(":focus")) return;
  const target = retryAction.value ?? shell.value?.querySelector<HTMLElement>(".mrp-body");
  target?.focus({ preventScroll: true });
}
async function gotoPage(page: number): Promise<void> {
  if (!Number.isSafeInteger(page) || page < 1 || manifest.value && page > manifest.value.pageCount) throw new MachReportError("param", messages.value.pageJumpInvalid ?? "请输入有效页码");
  loadController?.abort(); const controller = new AbortController(), seq = ++sequence;
  loadController = controller; loading.value = true; error.value = ""; failedPage.value = undefined;
  try {
    const value = await reader.load(page - 1, controller.signal);
    assertOutputActive(controller.signal); if (seq !== sequence) return;
    manifest.value = value.manifest; currentPage.value = page; stale.value = false;
    plan.value = { ...value.manifest.plan, pages: value.page ? [value.page] : [] };
    // While building, a page can first become available without changing its identity.
    reportKey.value = JSON.stringify([value.manifest.scope, value.manifest.id, value.manifest.version, page, value.page !== undefined]);
    emit("loaded", cloneReportSnapshot(value.manifest));
  } catch (cause) {
    if (!controller.signal.aborted && seq === sequence) {
      stale.value = true;
      reportError(cause, page);
    }
  }
  finally { if (seq === sequence) { loading.value = false; loadController = undefined; } }
}
async function reload(): Promise<void> { cancel(); reader.reset(); stale.value = !!plan.value; manifest.value = undefined; await gotoPage(1); }
async function exportDocument(format: "pdf" | "xlsx"): Promise<ReportRuntimeExportResult> {
  const source = props.source, pinned = manifest.value;
  if (!source.export || !pinned || !canExport.value || loading.value || exporting.value) throw new MachReportError("export", messages.value.documentFullExport);
  const controller = new AbortController(); exportController = controller; exporting.value = true;
  try {
    const result = await waitForOutput(source.export({ version: pinned.version, format, signal: controller.signal }), controller.signal);
    assertOutputActive(controller.signal); assertReportExportResult(result, format);
    if (source !== props.source || manifest.value?.version !== pinned.version || result.stats.pages !== pinned.pageCount) throw new MachReportError("export", "完整文档导出的版本或页数不一致");
    emit("exported", result);
    assertOutputActive(controller.signal);
    return result;
  } finally { if (exportController === controller) { exporting.value = false; exportController = undefined; } }
}
async function download(format: string): Promise<void> {
  if (format !== "pdf" && format !== "xlsx") return;
  const generation = sequence, source = props.source;
  const isCurrent = () => generation === sequence && source === props.source;
  try {
    const result = await exportDocument(format);
    // The exported listener can cancel or replace the preview before the file is handed off.
    if (!isCurrent()) return;
    const blob = new Blob([Uint8Array.from(result.bytes).buffer], { type: result.contentType });
    const url = URL.createObjectURL(blob), anchor = document.createElement("a");
    anchor.href = url; anchor.download = `report.${format}`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (cause) {
    if (!isCurrent() || cause && typeof cause === "object" && "name" in cause && cause.name === "AbortError") return;
    reportError(cause);
  }
}
watch(() => props.source, () => { cancel(); reader.dispose(); reader = createDocumentWindowReader(props.source); plan.value = undefined; manifest.value = undefined; if (mounted) void gotoPage(1); });
onMounted(() => { mounted = true; void gotoPage(1); });
onUnmounted(() => { mounted = false; cancel(); reader.dispose(); });
defineExpose({ reload, gotoPage, cancel, export: exportDocument, state: computed(() => cloneReportSnapshot({ manifest: manifest.value ?? null, currentPage: currentPage.value, loading: loading.value, exporting: exporting.value, error: error.value })) });
</script>
<template>
  <section ref="shell" class="mrp-document" :style="{ ...themeToCssVars(resolved.theme), height }" :aria-busy="busy" @keydown="navigate">
    <div class="mrp-document-status">
      <span role="status">{{ status }}</span>
      <button ref="documentAction" type="button" @click="actOnDocument">{{ busy ? messages.documentCancel : messages.documentRefresh }}</button>
    </div>
    <div v-if="error" class="mrp-document-error">
      <span role="alert">{{ error }}</span>
      <button v-if="failedPage !== undefined" ref="retryAction" type="button" @click="retryPage">{{ retryLabel }}</button>
    </div>
    <ReportPreview v-if="plan" :report-id="reportKey" :fetcher="fetcher" height="100%" :messages="messages" :preset="preset" :editable="false" :excel-import="false" :prefill="false" :data-comparison="false" :show-params="false" :show-export="canExport" :show-print="false" :show-pdf-window="false" :show-settings="false" :toolbar="{ search: false, thumbnails: false, exportFormats: [] }" :interaction="{ navigation: false, calculations: false }" @error="cause => reportError(cause)">
      <template #export><ReportExportMenu :messages="messages" :formats="['pdf', 'xlsx']" :busy="busy" @export="download" /></template>
      <template #pagination><ReportPagination :page-count="manifest?.pageCount ?? 0" :current-page="currentPage" :messages="messages" :busy="busy" @goto="gotoPage" /></template>
    </ReportPreview>
  </section>
</template>
<style scoped>
.mrp-document{box-sizing:border-box;display:flex;flex-direction:column;min-height:0;min-width:0;background:var(--mrp-shell-bg);color:var(--mrp-toolbar-fg);font-family:Arial,sans-serif;border:1px solid var(--mrp-toolbar-border);border-radius:10px;overflow:hidden}.mrp-document :deep(.mach-report-preview){flex:1;min-height:0;border:0}.mrp-document-status{display:flex;align-items:center;gap:12px;min-height:34px;padding:0 14px;background:var(--mrp-toolbar-bg);border-bottom:1px solid var(--mrp-toolbar-border);font-size:12px}.mrp-document-status span{flex:1}.mrp-document-status button{padding:3px 8px;border:1px solid var(--mrp-btn-border);border-radius:5px;background:transparent;color:var(--mrp-btn-fg);font:inherit;cursor:pointer}.mrp-document-status button:hover{background:var(--mrp-btn-hover-bg);color:var(--mrp-btn-hover-fg)}.mrp-document-status button:focus-visible{outline:2px solid var(--mrp-btn-active-bg);outline-offset:2px}.mrp-document-error{padding:8px 14px;color:var(--mrp-error-fg,#b91c1c);background:var(--mrp-error-bg,#fef2f2);font-size:12px;overflow-wrap:anywhere}
.mrp-document-error {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
}
.mrp-document-error span { flex: 1 1 220px; }
.mrp-document-error button {
  min-height: 28px;
  padding: 3px 9px;
  border: 1px solid currentColor;
  border-radius: 6px;
  background: var(--mrp-toolbar-bg);
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.mrp-document-error button:hover { background: var(--mrp-btn-hover-bg); }
.mrp-document-error button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
</style>
