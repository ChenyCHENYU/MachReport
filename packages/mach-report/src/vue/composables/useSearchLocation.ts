import { computed, onScopeDispose, watch } from "vue";
import type { ReportLocateEvent, ReportSearchSnapshot } from "../search";
import type { ReportSearchState } from "./useReportSearch";
import { findSearchHighlight } from "./useHighlight";

/** One current DOM marker and one completion per navigation intent, independent of window remounts. */
export function useSearchLocation(host: {
  search: ReportSearchState;
  changed(snapshot: ReportSearchSnapshot): void;
  located(event: ReportLocateEvent): void;
}) {
  let currentMark: HTMLElement | undefined;
  let completed = "";
  const snapshot = computed<ReportSearchSnapshot>(() => {
    const { search } = host, active = search.activeMatch.value;
    return Object.freeze({
      query: search.query.value, searching: search.searching.value,
      matchIndex: search.matchIndex.value, matchCount: search.matchCount.value,
      current: active?.target ? Object.freeze({ pageIndex: active.pageIndex, ...active.target }) : null
    });
  });
  function getState(): ReportSearchSnapshot {
    const value = snapshot.value;
    return Object.freeze({ ...value, current: value.current ? Object.freeze({ ...value.current }) : null });
  }
  function setMark(mark: HTMLElement | undefined): void {
    if (currentMark === mark) return;
    currentMark?.classList.remove("mrp-hit-current");
    currentMark?.removeAttribute("aria-current");
    currentMark = mark;
    currentMark?.classList.add("mrp-hit-current");
    currentMark?.setAttribute("aria-current", "true");
  }
  watch([() => host.search.activeMatch.value, host.search.navigationVersion], () => { setMark(undefined); completed = ""; }, { flush: "sync" });
  watch(snapshot, () => host.changed(getState()), { flush: "post", immediate: true });
  function mark(element: HTMLElement, pageIndex: number): HTMLElement | undefined {
    const active = host.search.activeMatch.value;
    if (!active || active.pageIndex !== pageIndex) return;
    const target = findSearchHighlight(element, active.target, active.occurrence);
    setMark(target);
    return target;
  }
  function complete(mark: HTMLElement): void {
    const state = getState();
    if (!state.current || mark !== currentMark) return;
    const key = `${state.query}:${state.matchIndex}:${JSON.stringify(state.current)}`;
    if (key === completed) return;
    completed = key;
    host.located(Object.freeze({ source: "search", address: state.current, search: state }));
  }
  onScopeDispose(() => setMark(undefined));
  return { getState, mark, complete };
}
