import { computed, onScopeDispose, ref, watch, type Ref } from "vue";
import type { OutputFormat, RenderPlan } from "@agile-team/mach-report";
import type { MachReportStateError } from "../controller";
import type { MachReportErrorCode } from "../errors";
import { DEFAULT_MESSAGES, type MachReportMessages } from "../config";
import type { ReportPrintOptions, ReportPrintCalibration } from "../print-options";
import { printResourceMessage } from "../print-resources";
import type { ReportPreviewDiagnostic } from "../guards";
import type { PdfExporter } from "../pdf-exporter";
import type { XlsxRenderOptions } from "../../xlsx/render-xlsx";
import { createPrintCalibrationPlan } from "../print-calibration";
import { usePreviewPrintExport, printPlans, type PreviewOutputOperation } from "./usePrintExport";
import type { useCellEditing } from "./useCellEditing";
import type { usePreviewDiagnostics } from "./usePreviewDiagnostics";
import type { usePreviewTask } from "./usePreviewTask";
import type { PreviewNotice } from "./usePreviewSession";
import type { ReportExportExecutionOptions } from "../../worker/auto-types";
import { usePreviewEncoding } from "./usePreviewEncoding";
import { classifyOutputFailure } from "./output-failure";

/** Preview output policy and physical-print calibration wrap the encoder task lifecycle. */
export function usePreviewOutput(host: {
  plan: Ref<RenderPlan | null>;
  busy(): boolean;
  wide(): boolean;
  defaultsPrint(): ReportPrintOptions | undefined;
  printOverrides(): ReportPrintOptions | undefined;
  messages(): MachReportMessages;
  fidelity(): "warn" | "strict" | undefined;
  execution(): ReportExportExecutionOptions | undefined;
  getPdfExporter(): PdfExporter;
  getXlsxOptions(): XlsxRenderOptions;
  editing: Pick<ReturnType<typeof useCellEditing>, "settle" | "active" | "saving" | "pendingLocalChanges">;
  diagnostics: ReturnType<typeof usePreviewDiagnostics>;
  task: ReturnType<typeof usePreviewTask>;
  feedback: { lastError: Ref<Readonly<MachReportStateError> | null>; notice: Ref<PreviewNotice | null>; reportError(message: string, code: MachReportErrorCode, cause?: unknown): void; warning(message: string): void };
}) {
  const { plan, editing, diagnostics, task } = host;
  const { lastError, notice: exportNotice, reportError } = host.feedback;
  const exporting = ref<string | null>(null), printing = ref(false);
  const localPrintCalibration = ref<ReportPrintCalibration>();
  const effectivePrintOptions = computed<ReportPrintOptions>(() => ({ ...host.defaultsPrint(), ...host.printOverrides(), calibration: localPrintCalibration.value ?? { ...host.defaultsPrint()?.calibration, ...host.printOverrides()?.calibration } }));
  watch([() => host.printOverrides(), () => host.defaultsPrint()], () => { localPrintCalibration.value = undefined; });
  let calibrationPrintController: AbortController | undefined;
  let outputGeneration = 0;
  function clearRecovery(): void {
    if (exportNotice.value?.recovery) exportNotice.value = null;
  }
  // A local edit can replace the plan without changing the page's loaded modules.
  watch(plan, () => { if (exportNotice.value?.recovery !== "reload") clearRecovery(); }, { flush: "sync" });

  const recoveryAction = computed(() => {
    const recovery = exportNotice.value?.recovery;
    if (!recovery) return;
    const messages = host.messages();
    const reload = recovery === "reload";
    const exportRetry = recovery !== "print" && recovery !== "pdf-window";
    const saveFirst = reload && editing.pendingLocalChanges.value;
    return {
      label: reload ? messages.outputReloadLabel ?? DEFAULT_MESSAGES.outputReloadLabel : exportRetry ? messages.outputRetryLabel ?? DEFAULT_MESSAGES.outputRetryLabel : messages.retry,
      hint: saveFirst ? messages.outputReloadSaveHint ?? DEFAULT_MESSAGES.outputReloadSaveHint : undefined,
      disabled: saveFirst || host.busy() || editing.saving.value || !!exporting.value || printing.value
    };
  });
  function outputFailed(message: string, code = "print", cause?: unknown, operation?: PreviewOutputOperation): void {
    const recovery = operation && classifyOutputFailure(cause);
    const messages = host.messages();
    if (recovery === "reload") exportNotice.value = { kind: "error", message: messages.outputReloadHint ?? DEFAULT_MESSAGES.outputReloadHint!, recovery };
    else if (recovery === "retry") exportNotice.value = { kind: "error", message: operation === "print" || operation === "pdf-window" ? message : messages.outputRetryHint ?? DEFAULT_MESSAGES.outputRetryHint!, recovery: operation };
    else exportNotice.value = { kind: "error", message };
    reportError(message, code as MachReportErrorCode, cause);
  }

  function outputAllowed(format: string): boolean {
    const snapshot = plan.value;
    if (!snapshot) return false;
    const normalized = ({ excel: "xlsx", image: "png", doc: "word" } as Record<string, string>)[format] ?? format;
    const target: OutputFormat = normalized === "pdf" ? "pdf" : normalized === "xlsx" ? "xlsx" : normalized === "png" ? "canvas" : "dom";
    // Native codecs own the bounded preflight on their isolated snapshot. Legacy injected PDF exporters still need this guard.
    if (target === "xlsx" || target === "pdf" && host.getPdfExporter().prepare) return true;
    const issues = diagnostics.inspectSummary(snapshot, target);
    if (plan.value !== snapshot) return false;
    if (issues.total && host.fidelity() === "strict") {
      exportNotice.value = { kind: "error", message: host.messages().diagnosticsStrict ?? "输出存在已知降级" };
      reportError(exportNotice.value.message, "export", { diagnostics: issues.entries, diagnosticSummary: issues });
      return false;
    }
    return true;
  }
  function getOutputDiagnostics(format: OutputFormat): readonly Readonly<ReportPreviewDiagnostic>[] {
    return plan.value ? diagnostics.inspect(plan.value, format) : [];
  }
  const exportApi = usePreviewPrintExport(plan, {
    encoding: usePreviewEncoding({ execution: host.execution, fidelity: host.fidelity, diagnostic: diagnostics.add, diagnosticSummary: diagnostics.addSummary,
      fidelityMessage: () => host.messages().diagnosticsStrict ?? "输出存在已知降级" }),
    getPdfExporter: host.getPdfExporter,
    beforeOutput: () => editing.settle(),
    onTask: (value) => task.receive(value, invalidatePending),
    onDiagnostic: diagnostics.add,
    onNote: message => diagnostics.add({ code: "xlsx-snapshot", message, severity: "info" }),
    getXlsxOptions: () => host.getXlsxOptions(),
    getPrintOptions: () => effectivePrintOptions.value,
    getPrintMessages: () => host.messages(),
    onError: outputFailed,
    onWarning: (message) => {
      exportNotice.value = { kind: "warning", message };
      diagnostics.add({ code: "output", severity: "warning", message });
      host.feedback.warning(message);
    },
    onBusy: (format) => {
      exporting.value = format;
      if (format) {
        exportNotice.value = {
          kind: "progress",
          message: host.messages().exporting.replace("{format}", format)
        };
      } else if (exportNotice.value?.kind === "progress") {
        exportNotice.value = null;
      }
    },
    onPrinting: (value) => { printing.value = value; }
  });
  const { releasePrintFrame, dispose } = exportApi;
  const canCalibratePrint = computed(() => {
    const page = plan.value?.pages[0];
    return !!page && !host.wide() && [page.pageWidthMm, page.pageHeightMm].every(size => size >= 25 && size <= 600);
  });
  async function testPrintCalibration(): Promise<void> {
    if (!canCalibratePrint.value || printing.value || host.busy()) return;
    const page = plan.value!.pages[0]!;
    printing.value = true;
    const controller = new AbortController(); calibrationPrintController = controller;
    try { await printPlans([createPrintCalibrationPlan(page.pageWidthMm, page.pageHeightMm)], { printOptions: effectivePrintOptions.value, signal: controller.signal, messages: host.messages() }); }
    catch (cause) { if (!controller.signal.aborted) outputFailed(printResourceMessage(cause, host.messages()), "print", cause); }
    finally { if (calibrationPrintController === controller) { printing.value = false; calibrationPrintController = undefined; } }
  }
  async function checkedOutput(format: string, start: () => Promise<void>): Promise<void> {
    if (host.busy()) return;
    const generation = outputGeneration;
    try {
      const ready = editing.settle();
      if (!(typeof ready === "boolean" ? ready : await ready)) return;
    } catch (cause) {
      if (generation === outputGeneration && !host.busy()) outputFailed(cause instanceof Error ? cause.message : host.messages().editingHint ?? "报表修改尚未完成", "export", cause);
      return;
    }
    if (generation !== outputGeneration || host.busy()) return;
    clearRecovery();
    lastError.value = null;
    if (outputAllowed(format)) await start();
  }
  function print(): Promise<void> { return checkedOutput("html", exportApi.print); }
  function exportAs(format: string): Promise<void> {
    return checkedOutput(format, () => exportApi.exportAs(format));
  }
  function openPdfWindow(): void {
    if (host.busy() || editing.active.value || editing.saving.value) {
      exportNotice.value = { kind: "warning", message: host.messages().editingHint ?? "请先确认单元格修改" };
      return;
    }
    clearRecovery();
    lastError.value = null;
    if (outputAllowed("pdf")) exportApi.openPdfWindow();
  }

  function recover(): boolean {
    const recovery = exportNotice.value?.recovery;
    if (!recovery || recoveryAction.value?.disabled) return false;
    clearRecovery();
    if (recovery === "reload") window.location.reload();
    else if (recovery === "pdf-window") openPdfWindow();
    else if (recovery === "print") void print();
    else void exportAs(recovery);
    return true;
  }

  function invalidatePending(): void { outputGeneration++; clearRecovery(); exportApi.invalidatePending(); }
  function invalidate(): void { outputGeneration++; clearRecovery(); calibrationPrintController?.abort(); releasePrintFrame(); }
  onScopeDispose(() => { outputGeneration++; calibrationPrintController?.abort(); dispose(); });
  return { exporting, printing, localPrintCalibration, effectivePrintOptions, canCalibratePrint, testPrintCalibration,
    print, exportAs, openPdfWindow, getOutputDiagnostics, invalidate, invalidatePending, cancel: invalidatePending, recoveryAction, recover };
}
