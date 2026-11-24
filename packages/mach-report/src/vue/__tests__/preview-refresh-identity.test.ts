import { describe, expect, it, vi } from "vitest";
import { effectScope, ref, watch } from "vue";
import { usePreviewRefresh } from "../composables/usePreviewRefresh";
import type { ReportRefreshOptions } from "../tools";

describe("refresh policy identity and field dependencies", () => {
  it("ignores equivalent inline objects and callback changes for pending observers", () => {
    const scope = effectScope();
    try {
      scope.run(() => {
        const input = ref<ReportRefreshOptions>({ pending: false, key: "v1", retry: vi.fn() });
        const refresh = usePreviewRefresh(() => input.value);
        const identity = refresh.value;
        const pendingReads = vi.fn(() => refresh.value.pending);
        watch(pendingReads, () => {}, { immediate: true, flush: "sync" });
        for (let i = 0; i < 10; i++) input.value = { pending: false, key: "v1", retry: vi.fn() };
        expect(refresh.value).toBe(identity);
        expect(pendingReads).toHaveBeenCalledTimes(1);
        expect(refresh.value.retry).toBe(input.value.retry);
        input.value = { pending: true, stale: true, retainPrevious: true, key: "v2" };
        expect(pendingReads).toHaveBeenCalledTimes(2);
        expect(refresh.value).toEqual({ pending: true, stale: true, retainPrevious: true, key: "v2" });
        expect("retry" in refresh.value).toBe(false);
      });
    } finally { scope.stop(); }
  });

  it("keeps default/prop precedence reactive and releases watchers with the owning scope", () => {
    const scope = effectScope();
    const defaults = ref<ReportRefreshOptions>({ pending: true, key: "preset", retainPrevious: true });
    const local = ref<ReportRefreshOptions>({ pending: false });
    const refresh = scope.run(() => usePreviewRefresh(() => ({ ...defaults.value, ...local.value })))!;
    expect(refresh.value).toEqual({ pending: false, key: "preset", retainPrevious: true });
    defaults.value.key = "next";
    expect(refresh.value.key).toBe("next");
    local.value = {};
    expect(refresh.value.pending).toBe(true);
    local.value = { key: undefined, stale: true };
    expect(refresh.value.key).toBeUndefined();
    local.value = {};
    expect(refresh.value.key).toBe("next");
    expect(refresh.value.stale).toBeUndefined();
    scope.stop();
    defaults.value.key = "unmounted";
    expect(refresh.value.key).toBe("next");
  });
});
