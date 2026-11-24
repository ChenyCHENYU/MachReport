<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { PlanComponent } from "@agile-team/mach-report";
import { inspectImageMediaMetadata } from "../output/media";
import ReportIcon from "../vue/ReportIcon.vue";
import { TEMPLATE_EDITOR_MESSAGES, type TemplateEditorMessages } from "./messages";
const props = defineProps<{ component: PlanComponent; disabled?: boolean; messages?: Partial<TemplateEditorMessages> }>();
const emit = defineEmits<{ (event: "change", source: string | undefined): void }>();
const m = computed(() => ({ ...TEMPLATE_EDITOR_MESSAGES, ...props.messages }));
const fileInput = ref<HTMLInputElement>(), advanced = ref(false), uploading = ref(false), error = ref(""), previewFailed = ref(false);
interface ImagePreview { source: string; format: string; width: number; height: number }
let inspectedSource: string | undefined, inspected: ImagePreview | undefined;
/** Retain only the current metadata, never a gallery of decoded image bytes. */
function inspect(source: string | undefined): ImagePreview | undefined {
  if (source === inspectedSource) return inspected;
  inspectedSource = source; inspected = undefined;
  if (!source) return;
  try {
    const image = inspectImageMediaMetadata(source);
    return inspected = { source: image.dataUrl, format: image.extension.toUpperCase(), width: image.width, height: image.height };
  } catch { return; }
}
const preview = computed(() => inspect(props.component.imageData));
let reader: FileReader | undefined, generation = 0, disposed = false;
function cancelUpload(): void {
  generation++; uploading.value = false;
  const active = reader; reader = undefined;
  if (active && active.readyState === FileReader.LOADING) active.abort();
}
watch([() => props.component, () => props.component.imageData, () => props.disabled], ([, source], [, previousSource]) => {
  cancelUpload();
  if (source !== previousSource) previewFailed.value = false;
  error.value = "";
}, { flush: "sync" });
onBeforeUnmount(() => { disposed = true; cancelUpload(); });
function change(source: string | undefined): void { if (!props.disabled && !uploading.value && !disposed) emit("change", source); }
function toggleSource(event: Event): void { advanced.value = (event.target as HTMLDetailsElement).open; }
function readFile(file: File, current: FileReader): Promise<string> {
  return new Promise((resolve, reject) => {
    current.onload = () => resolve(String(current.result));
    current.onerror = () => reject(current.error ?? new Error(m.value.imageReadError));
    current.onabort = () => reject(new DOMException("Image upload cancelled", "AbortError"));
    current.readAsDataURL(file);
  });
}
async function upload(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement, file = input.files?.[0];
  if (!file || props.disabled || disposed) return;
  cancelUpload(); const token = generation;
  error.value = ""; uploading.value = true;
  let current: FileReader | undefined;
  try {
    if (file.size > 4 * 1024 * 1024 || !["image/png", "image/jpeg"].includes(file.type)) throw new Error(m.value.imageBudget);
    current = new FileReader(); reader = current;
    const source = await readFile(file, current);
    if (disposed || token !== generation || props.disabled) return;
    if (!inspect(source)) throw new Error(m.value.imageInvalidSource);
    previewFailed.value = false;
    emit("change", source);
  } catch (cause) {
    if (!disposed && token === generation && !props.disabled) error.value = cause instanceof Error ? cause.message : m.value.imageReadError;
  } finally {
    if (current) { current.onload = null; current.onerror = null; current.onabort = null; }
    if (reader === current) reader = undefined;
    if (token === generation) uploading.value = false;
    input.value = "";
  }
}
</script>
<template>
  <div class="mr-image-inspector" :aria-busy="uploading">
    <div class="mr-image-summary">
      <div class="mr-image-thumbnail"><img v-if="preview && !previewFailed" :src="preview.source" :alt="m.imagePreview" decoding="async" @error="previewFailed = true" /><ReportIcon v-else name="file" :size="24" /></div>
      <div class="mr-image-information"><strong>{{ component.imageData ? m.imageCurrent : m.imageEmpty }}</strong><small v-if="preview && !previewFailed">{{ preview.format }} · {{ preview.width }} × {{ preview.height }} px</small><small v-else-if="component.imageData">{{ m.imagePreviewUnavailable }}</small><small v-else>{{ m.imageBudget }}</small></div>
    </div>
    <div class="mr-image-actions"><button type="button" :disabled="disabled || uploading" @click="fileInput?.click()"><ReportIcon name="upload" :size="13" />{{ uploading ? m.imageUploading : component.imageData ? m.imageReplace : m.imageUpload }}</button><button v-if="component.imageData" type="button" :disabled="disabled || uploading" :aria-label="m.imageRemove" @click="change(undefined)">{{ m.imageRemove }}</button></div>
    <input ref="fileInput" class="mr-image-file-input" type="file" accept="image/png,image/jpeg" :disabled="disabled" :aria-label="m.imageUpload" @change="upload" />
    <p v-if="error" class="mr-image-error" role="alert">{{ error }}</p>
    <details class="mr-image-source" :open="advanced" @toggle="toggleSource"><summary>{{ m.imageAdvancedSource }}</summary><label v-if="advanced">{{ m.imageSource }}<textarea rows="3" :value="component.imageData ?? ''" :disabled="disabled || uploading" @change="change(($event.target as HTMLTextAreaElement).value)" /></label></details>
  </div>
</template>
<style scoped>
.mr-image-inspector { display:grid; gap:9px; min-width:0; }
.mr-image-summary { display:flex; align-items:center; gap:11px; padding:10px; border:1px solid var(--mrp-toolbar-border,#e2e8f0); border-radius:8px; background:var(--mrp-shell-bg,#f8fafc); }
.mr-image-thumbnail { display:grid; place-items:center; flex:0 0 66px; width:66px; height:54px; overflow:hidden; border:1px solid var(--mrp-toolbar-border,#e2e8f0); border-radius:5px; background:var(--mrp-toolbar-bg,#fff); color:var(--mrp-btn-fg,#64748b); }
.mr-image-thumbnail img { display:block; width:100%; height:100%; object-fit:contain; }
.mr-image-information { display:grid; gap:4px; min-width:0; }
.mr-image-information strong { font-size:11px; font-weight:600; color:var(--mrp-toolbar-fg,#334155); }
.mr-image-information small { font-size:10px; line-height:1.6; color:var(--mrp-btn-fg,#64748b); overflow-wrap:anywhere; }
.mr-image-actions { display:flex; align-items:center; gap:6px; }
.mr-image-actions button { display:inline-flex; align-items:center; justify-content:center; gap:5px; min-height:29px; padding:4px 8px; border:1px solid var(--mrp-btn-border,#cbd5e1); border-radius:5px; background:var(--mrp-toolbar-bg,#fff); color:var(--mrp-btn-fg,#475569); font:inherit; font-size:11px; cursor:pointer; }
.mr-image-actions button:first-child { flex:1; color:var(--mrp-btn-hover-fg,#1d4ed8); }
.mr-image-actions button:hover:enabled { background:var(--mrp-btn-hover-bg,#eff6ff); color:var(--mrp-btn-hover-fg,#1d4ed8); }
.mr-image-actions button:disabled { opacity:.45; cursor:default; }
.mr-image-file-input { display:none!important; }
.mr-image-source { border-top:1px solid var(--mrp-toolbar-border,#e2e8f0); padding-top:8px; color:var(--mrp-btn-fg,#64748b); font-size:11px; }
.mr-image-source summary { cursor:pointer; }
.mr-image-source label { display:grid; gap:5px; margin:9px 0 0; }
.mr-image-source textarea { width:100%; min-width:0; padding:5px 7px; border:1px solid var(--mrp-btn-border,#cbd5e1); border-radius:5px; background:var(--mrp-toolbar-bg,#fff); color:var(--mrp-toolbar-fg,#334155); font:inherit; resize:vertical; }
.mr-image-error { margin:0; color:var(--mrp-error-fg,#b91c1c); font-size:11px; }
.mr-image-inspector :focus-visible { outline:2px solid var(--mrp-btn-active-bg,#2563eb); outline-offset:2px; }
</style>
