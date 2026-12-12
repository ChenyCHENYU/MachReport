import { computed, getCurrentInstance, nextTick, ref, watch } from "vue";
import type { RenderPlan } from "../../schema/render-plan";
import { createColumnDirectory, searchColumnDirectory, type ReportColumnEntry, type ReportColumnTarget } from "../column-directory";
import type { ReportSection } from "../tools";
import { usePopover } from "./usePopover";

/** Search every logical column; render a bounded list while keeping the input keyboard driven. */
export function useColumnDirectory(host: {
  plan(): RenderPlan | null | undefined;
  sections(): readonly ReportSection[];
  busy(): boolean;
  locate(target: ReportColumnTarget): void;
  locateField(field: string): void;
}) {
  const popup = usePopover();
  const field = ref("");
  const active = ref(0);
  const results = ref<HTMLElement | null>(null);
  const listId = `mrp-column-list-${getCurrentInstance()?.uid ?? 0}`;
  const directory = computed(() => createColumnDirectory(host.plan(), host.sections()));
  const matches = computed(() => searchColumnDirectory(directory.value, field.value));
  const groups = computed(() => {
    const byLabel = new Map<string, ReportColumnEntry[]>();
    for (const entry of matches.value.slice(0, 100)) {
      const items = byLabel.get(entry.group);
      if (items) items.push(entry);
      else byLabel.set(entry.group, [entry]);
    }
    // A group may span non-adjacent tables. Assign positions in the order displayed.
    let index = 0;
    return Array.from(byLabel, ([label, entries]) => ({
      label, items: entries.map(item => ({ item, index: index++ }))
    }));
  });
  const candidates = computed(() => groups.value.flatMap(group => group.items));
  watch([field, directory], () => {
    active.value = 0;
    if (results.value) results.value.scrollTop = 0;
  });
  watch(host.busy, (busy) => { if (busy) popup.close(); });
  watch(popup.opened, (opened) => {
    if (opened && active.value > 0) revealActive();
  });
  function revealActive(): void {
    void nextTick(() => results.value?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" }));
  }
  function choose(target: ReportColumnTarget): void {
    if (host.busy()) return;
    host.locate(target); popup.close(true);
  }
  function submit(): void {
    if (host.busy()) return;
    const target = candidates.value[active.value];
    if (target) choose(target.item);
    else if (field.value.trim()) { host.locateField(field.value.trim()); popup.close(true); }
  }
  function clear(): void {
    field.value = "";
    popup.panel.value?.querySelector<HTMLInputElement>("input")?.focus();
  }
  function onKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229 || !["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    if (event.key === "Enter") { submit(); return; }
    if (!candidates.value.length) return;
    active.value = (active.value + (event.key === "ArrowDown" ? 1 : -1) + candidates.value.length) % candidates.value.length;
    revealActive();
  }
  return { ...popup, field, active, results, listId, directory, matches, candidates, groups, choose, submit, clear, onSearchKeydown: onKeydown };
}
