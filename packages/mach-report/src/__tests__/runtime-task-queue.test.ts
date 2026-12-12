// @vitest-environment node
import { getEventListeners } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createReportTaskQueue } from "../server/task-queue";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
describe("有界可取消报表任务队列", () => {
  it("宿主复用配置时，任务事件和取消监听仍属于入队时的请求", async () => {
    const controller = new AbortController(), onEvent = vi.fn();
    const options = { signal: controller.signal, onEvent };
    const queue = createReportTaskQueue();
    const task = queue.enqueue(({ onEvent, taskId }) => {
      onEvent({ taskId, stage: "layout", status: "completed", completed: 1, total: 1 });
    }, options);
    options.signal = new AbortController().signal;
    options.onEvent = vi.fn();
    await task.result;
    expect(onEvent).toHaveBeenCalledOnce();
    expect(options.onEvent).not.toHaveBeenCalled();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    task.event!.status = "failed";
    task.progress!.completed = 9;
    expect(task.event!.status).toBe("completed");
    expect(task.progress!.completed).toBe(1);
  });

  it("限制并发和排队长度，运行进度可读取且取消后不提前释放仍运行的槽位", async () => {
    const queue = createReportTaskQueue({ concurrency: 1, maxQueued: 1 });
    const running = deferred<number>();
    const a = queue.enqueue(({ reportProgress }) => { reportProgress(1, 3); return running.promise; });
    const b = queue.enqueue(() => 2);
    const rejected = a.result.catch((error: unknown) => error);
    await turn();
    expect(a.progress).toEqual({ completed: 1, total: 3 });
    expect(() => queue.enqueue(() => 3)).toThrow(expect.objectContaining({ code: "queue-full" }));
    a.cancel();
    expect(await rejected).toMatchObject({ name: "AbortError" });
    expect(a.status).toBe("cancelled");
    expect(queue.active).toBe(1); expect(queue.pending).toBe(1);
    running.resolve(1);
    expect(await b.result).toBe(2);
    await turn(); expect(queue.active).toBe(0);
  });
  it("排队取消不执行任务，并发请求ID拒绝，完成后允许相同ID再次入队", async () => {
    const queue = createReportTaskQueue({ concurrency: 1, maxQueued: 2 });
    const pending = deferred<number>();
    const a = queue.enqueue(() => pending.promise, { id: "a" });
    const controller = new AbortController();
    let executed = false;
    const b = queue.enqueue(() => { executed = true; }, { id: "b", signal: controller.signal });
    const result = b.result.catch((error: unknown) => error);
    expect(() => queue.enqueue(() => 3, { id: "a" })).toThrow();
    controller.abort();
    expect(await result).toMatchObject({ name: "AbortError" });
    expect(queue.pending).toBe(0); expect(executed).toBe(false);
    pending.resolve(1); await a.result; await turn();
    expect(await queue.enqueue(() => 3, { id: "a" }).result).toBe(3);
  });
  it("结算成功或失败的结果前归还执行槽位和任务 ID", async () => {
    const queue = createReportTaskQueue({ concurrency: 1, maxQueued: 0 });
    const first = queue.enqueue(() => 1, { id: "daily" });
    expect(await first.result).toBe(1);
    expect(queue.active).toBe(0);
    const reason = new Error("报表生成失败");
    const failing = queue.enqueue(() => { throw reason; }, { id: "daily" });
    await expect(failing.result).rejects.toBe(reason);
    expect(queue.active).toBe(0);
    expect(await queue.enqueue(() => 2, { id: "daily" }).result).toBe(2);
  });
  it("关闭取消排队任务并拒绝新任务，默认允许运行任务完成", async () => {
    const queue = createReportTaskQueue(); const pending = deferred<number>();
    const a = queue.enqueue(() => pending.promise);
    const b = queue.enqueue(() => 2); const result = b.result.catch((error: unknown) => error);
    queue.close();
    expect(await result).toMatchObject({ name: "ReportRuntimeError", code: "closed" });
    expect(() => queue.enqueue(() => 3)).toThrow(expect.objectContaining({ code: "closed" }));
    pending.resolve(1); expect(await a.result).toBe(1);
  });

  it("自动ID跳过运行中的显式ID，保留空闲并发槽及显式重复保护", async () => {
    const queue = createReportTaskQueue({ concurrency: 2, maxQueued: 2 });
    const pending = deferred<number>();
    const manual = queue.enqueue(() => pending.promise, { id: "report-1" });
    try {
      expect(() => queue.enqueue(() => 0, { id: "report-1" })).toThrow(expect.objectContaining({ code: "queue-full" }));
      const automatic = queue.enqueue(() => 2);
      expect(automatic.id).toBe("report-2");
      expect(queue.active).toBe(2); expect(queue.pending).toBe(0);
      expect(await automatic.result).toBe(2);
      pending.resolve(1); expect(await manual.result).toBe(1);
      await turn();
      expect(queue.active).toBe(0);
      expect(await queue.enqueue(() => 3, { id: "report-1" }).result).toBe(3);
    } finally { pending.resolve(1); await manual.result; queue.close(); }
  });

  it("自动ID也跳过排队ID，取消后允许显式复用且任务不丢失", async () => {
    const queue = createReportTaskQueue({ concurrency: 1, maxQueued: 3 });
    const pending = deferred<number>();
    const running = queue.enqueue(() => pending.promise, { id: "report-1" });
    const manual = queue.enqueue(() => 2, { id: "report-2" });
    const cancelled = manual.result.catch((error: unknown) => error);
    let automatic: ReturnType<typeof queue.enqueue<number>> | undefined, reused: ReturnType<typeof queue.enqueue<number>> | undefined;
    try {
      automatic = queue.enqueue(() => 3);
      expect(automatic.id).toBe("report-3");
      expect(() => queue.enqueue(() => 0, { id: "report-2" })).toThrow(expect.objectContaining({ code: "queue-full" }));
      manual.cancel();
      expect(await cancelled).toMatchObject({ name: "AbortError" });
      reused = queue.enqueue(() => 4, { id: "report-2" });
      pending.resolve(1);
      expect(await running.result).toBe(1);
      expect(await automatic.result).toBe(3);
      expect(await reused.result).toBe(4);
      await turn(); expect(queue.active).toBe(0); expect(queue.pending).toBe(0);
    } finally {
      pending.resolve(1); await running.result;
      await automatic?.result; await reused?.result;
      queue.close();
    }
  });
});
