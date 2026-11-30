import { shallowRef } from "vue";
import type { ReportPreviewTask, ReportPreviewTaskStage } from "../guards";

let taskSequence = 0;
export function usePreviewTask(onTask: (task: Readonly<ReportPreviewTask>) => void) {
  const state = shallowRef<Readonly<ReportPreviewTask> | null>(null);
  const active = new Map<string, { task: Readonly<ReportPreviewTask>; cancel: () => void }>();
  function publish(value: Readonly<ReportPreviewTask>): void {
    state.value = value;
    try { onTask(value); } catch { /* An observer cannot fail the operation. */ }
  }
  function receive(task: Readonly<ReportPreviewTask>, cancel: () => void): void {
    const current = state.value?.taskId === task.taskId;
    const snapshot = Object.freeze({ ...task });
    if (task.status === "running") {
      const known = active.has(task.taskId);
      active.set(task.taskId, { task: snapshot, cancel });
      if (current || !known) publish(snapshot);
      return;
    }
    if (active.delete(task.taskId) && current) {
      // Continue displaying the latest remaining operation with its own cancel action.
      let visible = snapshot;
      for (const entry of active.values()) visible = entry.task;
      publish(visible);
    }
  }
  function start(kind: ReportPreviewTask["kind"], stage: ReportPreviewTaskStage, cancel: () => void) {
    const taskId = `mr-task-${Date.now().toString(36)}-${++taskSequence}`;
    receive({ taskId, kind, stage, status: "running", cancellable: true }, cancel);
    function update(next: ReportPreviewTaskStage, completed?: number, total?: number): void {
      const entry = active.get(taskId);
      if (entry) receive({ ...entry.task, stage: next, completed, total }, cancel);
    }
    function finish(status: Exclude<ReportPreviewTask["status"], "running"> = "completed"): void {
      const entry = active.get(taskId);
      if (entry) receive({ ...entry.task, status, cancellable: false }, cancel);
    }
    return { taskId, update, finish };
  }
  function cancel(): void {
    const entry = state.value && active.get(state.value.taskId);
    if (!entry) return;
    receive({ ...entry.task, status: "cancelled", cancellable: false }, entry.cancel);
    entry.cancel();
  }
  return { state, start, cancel, receive };
}
