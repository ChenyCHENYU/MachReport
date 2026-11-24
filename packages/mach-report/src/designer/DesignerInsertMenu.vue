<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import type { DatasetContract } from "@agile-team/mach-report";
import { usePopoverBounds } from "../vue/composables/usePopoverBounds";
import ReportIcon from "../vue/ReportIcon.vue";
import type { CanvasInsertKind } from "./canvas-commands";
import {
  DESIGNER_INSERT_MESSAGES,
  type DesignerInsertMessages,
} from "./insertion-messages";
const props = defineProps<{
  disabled?: boolean;
  repeat?: boolean;
  fields?: DatasetContract["fields"];
  columns?: boolean;
  usedFields?: string[];
  messages?: Partial<DesignerInsertMessages>;
}>();
const emit = defineEmits<{
  (event: "insert", kind: CanvasInsertKind): void;
  (event: "field", field: string): void;
  (event: "fields", fields: string[]): void;
}>();
const m = computed(() => ({ ...DESIGNER_INSERT_MESSAGES, ...props.messages }));
const open = ref(false),
  choosingField = ref(false),
  query = ref("");
const trigger = ref<HTMLButtonElement>(),
  search = ref<HTMLInputElement>();
const root = ref<HTMLElement | null>(null);
const popupStyle = usePopoverBounds(open, root, 340);
const selectedFields = ref<string[]>([]);
watch(() => [props.fields, props.usedFields], () => {
  selectedFields.value = selectedFields.value.filter(field => props.fields?.some(item => item.field === field) && !(props.columns && props.usedFields?.includes(field)));
});
function toggleField(name: string, checked: boolean): void {
  if (checked && selectedFields.value.length < 100) selectedFields.value = [...selectedFields.value, name];
  else if (!checked) selectedFields.value = selectedFields.value.filter(field => field !== name);
}
function addSelected(): void { emit("fields", selectedFields.value.slice()); close(); }
const items = computed(() =>
  (
    ["text", "qrcode", "barcode", "image", "list", "chart", "rect"] as const
  ).filter((kind) => !props.repeat || !["list", "chart"].includes(kind)),
);
const visibleFields = computed(() =>
  (props.fields ?? [])
    .filter((field) =>
      `${field.label ?? ""} ${field.field}`
        .toLowerCase()
        .includes(query.value.toLowerCase()),
    )
    .slice(0, 100),
);
const hints = computed(() => ({
  text: m.value.textHint,
  qrcode: m.value.codeHint,
  barcode: m.value.codeHint,
  image: m.value.imageHint,
  list: m.value.listHint,
  chart: m.value.chartHint,
  rect: m.value.rectHint,
}));
function close(): void {
  open.value = false;
  choosingField.value = false;
  query.value = "";
  selectedFields.value = [];
  trigger.value?.focus();
}
function insert(kind: CanvasInsertKind): void {
  emit("insert", kind);
  close();
}
async function chooseFields(): Promise<void> {
  choosingField.value = true;
  await nextTick();
  search.value?.focus();
}
function field(name: string): void {
  emit("field", name);
  close();
}
let focusFrame: number | undefined;
function dismiss(): void {
  open.value = false;
  choosingField.value = false;
  query.value = "";
  selectedFields.value = [];
}
function focusControl(event: MouseEvent): void {
  if (event.button !== 0 || !(event.target instanceof Element)) return;
  const container = event.currentTarget as HTMLElement;
  // An item can unmount this menu and focus a confirmation before click bubbles.
  if (!container.contains(event.target)) return;
  const control = event.target.closest<HTMLElement>("button,input,select,textarea,a[href],[tabindex]");
  const target = !open.value ? trigger.value : control && container.contains(control) && !control.matches(":disabled")
    ? control : container.querySelector<HTMLElement>(".mr-insert-panel") ?? trigger.value;
  // Safari pointer activation does not consistently focus checkboxes/buttons.
  // Native mousedown can blur it again, so the bubbled click restores ownership.
  // Neither event cancels native click/change or text-input caret behaviour.
  target?.focus({ preventScroll: true });
}
function focusOut(event: FocusEvent): void {
  const container = event.currentTarget as HTMLElement;
  if (container.contains(event.relatedTarget as Node | null)) return;
  if (event.relatedTarget) {
    dismiss();
    return;
  }
  // Removing the focused menu item transfers focus to the field search.
  // Inspect it after the browser's focus transition and Vue's DOM update.
  if (focusFrame !== undefined) cancelAnimationFrame(focusFrame);
  focusFrame = requestAnimationFrame(() => {
    focusFrame = undefined;
    if (container.isConnected && !container.contains(document.activeElement)) dismiss();
  });
}
onBeforeUnmount(() => { if (focusFrame !== undefined) cancelAnimationFrame(focusFrame); });
</script>
<template>
  <div ref="root" class="mr-insert mr-designer-controls" @keydown.esc.prevent.stop="close" @focusout="focusOut" @pointerdown="focusControl" @click="focusControl">
    <button
      ref="trigger"
      class="mr-insert-trigger"
      type="button"
      :disabled="disabled"
      :aria-expanded="open"
      aria-haspopup="dialog"
      @click="open = !open"
    >
      <span aria-hidden="true">＋</span>{{ m.add }}
    </button>
    <div
      v-if="open"
      class="mr-insert-panel" :style="popupStyle"
      role="dialog"
      tabindex="-1"
      :aria-label="m.title"
    >
      <header>
        <strong>{{
          choosingField ? (columns ? m.columnField : m.field) : m.title
        }}</strong><button type="button" :aria-label="m.close" @click="close"><ReportIcon name="close" :size="16" /></button>
      </header>
      <template v-if="choosingField">
<button
          type="button"
          class="mr-insert-back"
          @click="choosingField = false"
        >
          ‹ {{ m.back }}
</button><input
          ref="search"
          v-model="query"
          :aria-label="m.search"
          :placeholder="m.search"
        />
        <div class="mr-insert-fields">
          <div
            v-for="item in visibleFields"
            :key="item.field"
            class="mr-insert-field-row"
          >
            <input type="checkbox" :aria-label="`${m.selectField} ${item.label || item.field}`" :checked="selectedFields.includes(item.field)" :disabled="columns && usedFields?.includes(item.field) || !selectedFields.includes(item.field) && selectedFields.length >= 100" @change="toggleField(item.field, ($event.target as HTMLInputElement).checked)" />
            <button type="button" :disabled="columns && usedFields?.includes(item.field)" @click="field(item.field)"><strong>{{ item.label || item.field }}</strong><small>{{ item.field }}</small></button>
          </div>
          <p v-if="!visibleFields.length">{{ m.noFields }}</p>
        </div>
        <footer class="mr-insert-batch"><small>{{ selectedFields.length ? m.selectedCount.replace('{count}', String(selectedFields.length)) : m.batchHint }}</small><button type="button" :disabled="!selectedFields.length" @click="addSelected">{{ m.addSelected }}</button></footer>
</template>
      <div v-else class="mr-insert-grid">
        <button
          v-if="fields?.length"
          type="button"
          class="mr-insert-field"
          @click="chooseFields"
        >
          <strong>{{ columns ? m.columnField : m.field }}</strong><small>{{ m.fieldHint }}</small>
</button><button
          v-for="kind in items"
          :key="kind"
          type="button"
          @click="insert(kind)"
        >
          <strong>{{ m[kind] }}</strong><small>{{ hints[kind] }}</small>
        </button>
      </div>
    </div>
  </div>
</template>
<style src="./designer-controls.css"></style>
<style scoped>
.mr-insert {
  position: relative;
  flex: none;
}
.mr-insert-trigger {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 6px 11px !important;
  border-color: var(--mrp-btn-border, #c8d9ee) !important;
  background: var(--mrp-btn-hover-bg, #eef5ff) !important;
  color: var(--mrp-btn-hover-fg, #255c95) !important;
  font-weight: 600;
}
.mr-insert-trigger span {
  font-size: 17px;
  line-height: 1;
}
.mr-insert-panel {
  position: absolute;
  box-sizing: border-box;
  overflow: auto;
  z-index: 60;
  top: calc(100% + 8px);
  right: 0;
  width: 340px;
  max-width: calc(100vw - 40px);
  padding: 12px;
  border: 1px solid var(--mrp-toolbar-border, #dce6f2);
  border-radius: 12px;
  background: var(--mrp-toolbar-bg, #fff);
  box-shadow: 0 14px 40px var(--mrp-shadow-color, #17324d24);
  color: var(--mrp-toolbar-fg, #334155);
}
.mr-insert-panel header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.mr-insert-panel header button {
  flex: none;
  width: 32px;
  height: 32px;
  min-height: 32px;
  padding: 0;
  line-height: 1;
  border: 0;
  background: transparent;
  color: var(--mrp-btn-fg, #64748b);
  cursor: pointer;
}
.mr-insert-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.mr-insert-grid button,
.mr-insert-fields button {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  border: 1px solid var(--mrp-toolbar-border, #e2e8f0);
  border-radius: 7px;
  background: var(--mrp-toolbar-bg, #fff);
  padding: 10px;
  text-align: left;
  cursor: pointer;
  color: inherit;
}
.mr-insert-field-row{display:flex;align-items:center;gap:5px}.mr-insert-field-row>input{width:15px;flex:none;accent-color:var(--mrp-btn-active-bg,#2563eb)}.mr-insert-field-row>button{flex:1}.mr-insert-batch{display:flex;align-items:center;gap:8px;border-top:1px solid var(--mrp-toolbar-border,#e2e8f0);padding-top:9px;margin-top:8px}.mr-insert-batch small{flex:1;color:var(--mrp-btn-fg,#64748b);font-size:10px}.mr-insert-batch button{flex:none}
.mr-insert-grid button:hover,
.mr-insert-fields button:hover {
  background: var(--mrp-btn-hover-bg, #f1f7ff);
  border-color: var(--mrp-btn-border, #a9c5e8);
}
.mr-insert-fields button:disabled {
  cursor: default;
  background: var(--mrp-shell-bg, #f8fafc);
  border-color: var(--mrp-toolbar-border, #e2e8f0);
}
.mr-insert-grid small,
.mr-insert-fields small {
  font-size: 10px;
  color: var(--mrp-btn-fg, #75869c);
  line-height: 1.5;
}
.mr-insert-field {
  grid-column: 1/-1;
  background: var(--mrp-btn-hover-bg, #f5f9ff) !important;
}
.mr-insert-panel input {
  box-sizing: border-box;
  width: 100%;
  padding: 7px 9px;
  border: 1px solid var(--mrp-toolbar-border, #cfdaea);
  border-radius: 6px;
  font: inherit;
}
.mr-insert-back {
  margin: 0 0 8px;
  border: 0;
  background: transparent;
  color: var(--mrp-btn-hover-fg, #356da8);
  cursor: pointer;
}
.mr-insert-fields {
  display: grid;
  gap: 5px;
  max-height: 280px;
  overflow: auto;
  margin-top: 8px;
}
.mr-insert-panel :focus-visible {
  outline: 2px solid var(--mrp-btn-active-bg, #2563eb);
  outline-offset: 2px;
}
</style>
