import { afterEach, describe, expect, it, vi } from "vitest";
import { h, nextTick, ref } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { provideTemplateToolDrafts, useTemplateToolDraft } from "../useTemplateToolDrafts";

const wrappers: VueWrapper[] = [];
afterEach(() => { for (const wrapper of wrappers.splice(0)) wrapper.unmount(); });
function fixture() {
  const value = ref("base"), applied = ref("base"), key = ref("params:0");
  const padding = "x".repeat(50_000);
  const serialize = (value: string) => JSON.stringify({ value, padding });
  const snapshot = vi.fn(() => serialize(value.value));
  const pending = vi.fn(() => value.value !== applied.value);
  const changed = vi.fn();
  let bridge!: ReturnType<typeof provideTemplateToolDrafts>;
  const Consumer = { setup() {
    useTemplateToolDraft({ key: () => key.value, baseline: () => serialize(applied.value), pending, snapshot,
      restore(text, baseline) { applied.value = JSON.parse(baseline).value; value.value = JSON.parse(text).value; },
      reset() { value.value = applied.value; }
    });
    return () => null;
  } };
  const wrapper = mount({ setup() {
    bridge = provideTemplateToolDrafts(() => {}, changed);
    return () => h(Consumer);
  } });
  wrappers.push(wrapper);
  return { wrapper, value, applied, key, bridge, snapshot, pending, changed, serialize };
}

describe("tool draft observation", () => {
  it("serializes an edited payload once per flush and forwards that same observed snapshot", async () => {
    const current = fixture(); await nextTick();
    current.snapshot.mockClear(); current.pending.mockClear(); current.changed.mockClear();
    current.value.value = "first"; current.value.value = "latest";
    await nextTick();
    expect(current.snapshot).toHaveBeenCalledTimes(1);
    expect(current.pending).toHaveBeenCalledTimes(1);
    expect(current.changed).toHaveBeenCalledTimes(1);
    expect(current.bridge.records.value["params:0"]).toEqual({ baseline: current.serialize("base"), value: current.serialize("latest") });
    current.snapshot.mockClear(); current.pending.mockClear();
    current.applied.value = "latest"; await nextTick();
    expect(current.snapshot).toHaveBeenCalledTimes(1);
    expect(current.pending).toHaveBeenCalledTimes(1);
    expect(current.bridge.records.value).toEqual({});
  });

  it("preserves restore scopes and stops observing after the consumer is unmounted", async () => {
    const current = fixture(); await nextTick();
    const saved = {
      "params:0": { baseline: current.serialize("base"), value: current.serialize("first") },
      "params:1": { baseline: current.serialize("other base"), value: current.serialize("other draft") }
    };
    current.bridge.restore(saved); await nextTick(); await nextTick();
    expect(current.value.value).toBe("first");
    current.key.value = "params:1"; await nextTick(); await nextTick();
    expect(current.value.value).toBe("other draft");
    expect(current.applied.value).toBe("other base");
    expect(current.bridge.records.value).toEqual(saved);
    current.wrapper.unmount(); wrappers.splice(wrappers.indexOf(current.wrapper), 1);
    current.snapshot.mockClear(); current.changed.mockClear();
    current.value.value = "after unmount"; await nextTick();
    expect(current.snapshot).not.toHaveBeenCalled(); expect(current.changed).not.toHaveBeenCalled();
    expect(current.bridge.records.value).toEqual(saved);
  });
});
