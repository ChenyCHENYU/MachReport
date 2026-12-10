// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOutputScheduler, outputCheckpoint } from "../output/progress";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("operation-owned output checkpoints", () => {
  it("notifies every completed page while sharing the existing work counter", async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    const onProgress = vi.fn(), options = { onProgress }, schedule = createOutputScheduler(options);
    for (let unit = 0; unit < 4094; unit++) expect(schedule()).toBeUndefined();
    await outputCheckpoint(options, 1, 3, schedule);
    expect(vi.getTimerCount()).toBe(0);
    const next = outputCheckpoint(options, 2, 3, schedule);
    expect(onProgress.mock.calls).toEqual([[1, 3], [2, 3]]);
    expect(vi.getTimerCount()).toBe(1);
    await vi.runAllTimersAsync(); await next;
    const final = outputCheckpoint(options, 3, 3, schedule);
    expect(vi.getTimerCount()).toBe(1);
    await vi.runAllTimersAsync(); await final;
    expect(onProgress.mock.calls).toEqual([[1, 3], [2, 3], [3, 3]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("yields at the same time threshold and rejects cancellation before another page", async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    const controller = new AbortController(), reason = new Error("cancel shared slice");
    const options = { signal: controller.signal, onProgress: vi.fn() }, schedule = createOutputScheduler(options);
    vi.setSystemTime(8);
    setTimeout(() => controller.abort(reason), 0);
    const pending = outputCheckpoint(options, 1, 10, schedule);
    const rejected = expect(pending).rejects.toBe(reason);
    await vi.runAllTimersAsync(); await rejected;
    expect(() => schedule()).toThrow(reason);
    expect(options.onProgress.mock.calls).toEqual([[1, 10]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves the final yield for a small output and legacy callers without a scheduler", async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    for (const schedule of [undefined, createOutputScheduler({})]) {
      const pending = outputCheckpoint({ onProgress: vi.fn() }, 1, 1, schedule);
      expect(vi.getTimerCount()).toBe(1);
      await vi.runAllTimersAsync(); await pending;
    }
    const legacy = outputCheckpoint({ onProgress: vi.fn() }, 1, 10);
    expect(vi.getTimerCount()).toBe(1);
    await vi.runAllTimersAsync(); await legacy;
    const unused = vi.fn();
    await outputCheckpoint({}, 1, 1, unused);
    expect(unused).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("honors synchronous observer cancellation without scheduling or swallowing its reason", async () => {
    vi.useFakeTimers();
    const controller = new AbortController(), reason = new Error("cancel from progress"), schedule = vi.fn();
    await expect(outputCheckpoint({ signal: controller.signal, onProgress: () => controller.abort(reason) }, 1, 10, schedule)).rejects.toBe(reason);
    expect(schedule).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
});
