<script setup lang="ts">
import { computed, getCurrentInstance } from "vue";
import { TEMPLATE_EDITOR_MESSAGES, type TemplateEditorMessages } from "./messages";
import type { CanvasAlign } from "./useCanvasSelection";
const props = defineProps<{ selectedCount: number; movableCount: number; allLocked: boolean; disabled?: boolean; flow?: boolean; messages?: Partial<TemplateEditorMessages> }>();
const emit = defineEmits<{ (event: "lock"): void; (event: "align", value: CanvasAlign): void; (event: "distribute", value: "horizontal" | "vertical"): void }>();
const m = computed(() => ({ ...TEMPLATE_EDITOR_MESSAGES, ...props.messages }));
const id = `mr-canvas-arrange-${getCurrentInstance()?.uid ?? 0}`;
const alignDisabled = computed(() => props.disabled || props.flow || props.movableCount < 2);
const distributionDisabled = computed(() => props.disabled || props.flow || props.movableCount < 3);
const reason = computed(() => {
  if (props.allLocked) return m.value.arrangeLockedReason;
  if (props.flow) return m.value.arrangeFlowReason;
  if (props.selectedCount > 1 && props.movableCount < 2) return m.value.arrangeLockedReason;
  if (props.selectedCount > 1 && props.movableCount < 3) return m.value.arrangeSpacingReason;
  if (props.selectedCount > props.movableCount) return m.value.arrangeSkippedLocks.replace("{count}", String(props.selectedCount - props.movableCount));
  return props.selectedCount < 2 ? m.value.arrangeMultipleHint : "";
});
function align(event: Event): void {
  const target = event.target as HTMLSelectElement;
  if (!alignDisabled.value && target.value) emit("align", target.value as CanvasAlign);
  target.value = "";
}
function distribute(axis: "horizontal" | "vertical"): void { if (!distributionDisabled.value) emit("distribute", axis); }
</script>
<template>
  <section class="mr-canvas-arrange" :aria-label="m.arrangeSelection">
    <div class="mr-canvas-arrange-heading"><strong>{{ m.arrangeSelectedCount.replace('{count}', String(selectedCount)) }}</strong><button type="button" :disabled="disabled" @click="emit('lock')">{{ allLocked ? m.unlockSelection : m.lockSelection }}</button></div>
    <div v-if="selectedCount > 1" class="mr-canvas-arrange-actions" :aria-describedby="reason ? id : undefined">
      <select :aria-label="m.alignSelection" :disabled="alignDisabled" :aria-describedby="reason ? id : undefined" @change="align"><option value="">{{ m.alignSelection }}</option><option value="left">{{ m.leftEdges }}</option><option value="center">{{ m.centers }}</option><option value="right">{{ m.rightEdges }}</option><option value="top">{{ m.topEdges }}</option><option value="middle">{{ m.middles }}</option><option value="bottom">{{ m.bottomEdges }}</option></select>
      <button type="button" :disabled="distributionDisabled" :aria-describedby="reason ? id : undefined" @click="distribute('horizontal')">{{ m.horizontalSpacing }}</button><button type="button" :disabled="distributionDisabled" :aria-describedby="reason ? id : undefined" @click="distribute('vertical')">{{ m.verticalSpacing }}</button>
    </div>
    <small v-if="reason" :id="id" class="mr-canvas-arrange-reason">{{ reason }}</small>
  </section>
</template>
<style scoped>
.mr-canvas-arrange { display:grid; gap:8px; padding:10px 0; margin-bottom:10px; border-bottom:1px solid var(--mrp-toolbar-border,#e2e8f0); }
.mr-canvas-arrange button,.mr-canvas-arrange select { box-sizing:border-box; min-width:0; min-height:28px; border:1px solid var(--mrp-btn-border,#cbd5e1); border-radius:6px; padding:4px 7px; background:var(--mrp-toolbar-bg,#fff); color:var(--mrp-btn-fg,#475569); font:inherit; font-size:11px; line-height:18px; }
.mr-canvas-arrange button { display:inline-flex; align-items:center; justify-content:center; gap:5px; cursor:pointer; }
.mr-canvas-arrange select { width:100%; cursor:pointer; }
.mr-canvas-arrange button:hover:enabled,.mr-canvas-arrange select:hover:enabled { background:var(--mrp-btn-hover-bg,#eff6ff); color:var(--mrp-btn-hover-fg,#1d4ed8); }
.mr-canvas-arrange :disabled { opacity:.45; cursor:default; }
.mr-canvas-arrange :focus-visible { outline:2px solid var(--mrp-btn-active-bg,#2563eb); outline-offset:2px; }
.mr-canvas-arrange-heading { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.mr-canvas-arrange-heading strong { color:var(--mrp-btn-fg,#64748b); font-size:11px; font-weight:500; }
.mr-canvas-arrange-heading button { padding:3px 7px; font-size:11px; }
.mr-canvas-arrange-actions { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
.mr-canvas-arrange-actions select { grid-column:1 / -1; }
.mr-canvas-arrange-actions button { padding:4px 6px; font-size:11px; }
.mr-canvas-arrange-reason { color:var(--mrp-btn-fg,#64748b); font-size:10px; line-height:1.6; }
</style>
