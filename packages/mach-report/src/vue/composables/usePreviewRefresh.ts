import { computed, shallowReactive, watch } from "vue";
import type { ReportRefreshOptions } from "../tools";

/** Track policy fields independently, including on Vue versions before computed stability. */
export function usePreviewRefresh(source: () => ReportRefreshOptions) {
  const policy = shallowReactive<ReportRefreshOptions>({});
  watch(source, next => {
    for (const key of Object.keys(policy)) {
      if (!Object.prototype.hasOwnProperty.call(next, key)) Reflect.deleteProperty(policy, key);
    }
    Object.assign(policy, next);
  }, { immediate: true, flush: "sync" });
  // Recreated inline objects (or retry callbacks) must not invalidate loading/canPrint.
  return computed(() => policy);
}
