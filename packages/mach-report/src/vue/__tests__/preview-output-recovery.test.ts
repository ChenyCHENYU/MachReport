// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import type { RenderPlan } from "@agile-team/mach-report";
import ReportPreview from "../ReportPreview.vue";
import type { MachReportController } from "../controller";
import type { MachReportMessages } from "../config";
import type { PdfExporter } from "../pdf-exporter";
import { MACH_REPORT_PDF_EXPORTER_KEY } from "../injection-keys";

const wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const plan: RenderPlan = { schemaVersion: "output-recovery", pages: [{ pageWidthMm: 80, pageHeightMm: 55, components: [
  { kind: "rect", leftMm: 5, topMm: 10, widthMm: 60, heightMm: 12, grid: { colWidthsMm: [60], cells: [[{ text: "original", value: "original" }]] } }
] }] };

async function preview(exporter: PdfExporter, messages?: Partial<MachReportMessages>) {
  const wrapper = mount(ReportPreview, { props: { reportId: "export-recovery", fetcher: async () => plan, editable: true, messages },
    global: { provide: { [MACH_REPORT_PDF_EXPORTER_KEY]: exporter } }, attachTo: document.body });
  wrappers.push(wrapper);
  await vi.waitFor(() => expect(wrapper.get("td").text()).toBe("original"));
  return { wrapper, report: wrapper.vm as unknown as MachReportController };
}

describe("preview export recovery", () => {
  it("retains the original error object and retries the same format only on demand", async () => {
    const cause = Object.assign(new Error("temporary connection"), { code: "ECONNRESET" });
    const exporter = vi.fn<PdfExporter>().mockRejectedValueOnce(cause).mockResolvedValueOnce(new Uint8Array([37, 80, 68, 70]));
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const { wrapper, report } = await preview(exporter, { outputRetryLabel: "Try export again" });

    await report.exportAs("pdf");
    const [message, detail] = wrapper.emitted("error")![0]!;
    expect(message).toBe("PDF 导出失败: temporary connection");
    expect(detail).toMatchObject({ code: "pdf" });
    expect((detail as { cause: unknown }).cause).toBe(cause);
    expect(report.state?.error?.cause).toBe(cause);
    expect(exporter).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();

    const button = wrapper.get<HTMLButtonElement>(".mrp-output-recovery");
    expect(button.text()).toBe("Try export again");
    button.element.focus();
    await button.trigger("click");
    await flushPromises();
    expect(exporter).toHaveBeenCalledTimes(2);
    expect(download).toHaveBeenCalledOnce();
    expect(report.state?.error).toBeNull();
    expect(wrapper.find(".mrp-output-recovery").exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.get(".mrp-body").element);
  });

  it("refreshes only after a click and only after local report edits have been resolved", async () => {
    const cause = new TypeError("Failed to fetch dynamically imported module: https://example.test/assets/export-old.js");
    const exporter = vi.fn<PdfExporter>().mockRejectedValue(cause);
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    const { wrapper, report } = await preview(exporter);
    await wrapper.get("td").trigger("dblclick");
    await vi.waitFor(() => expect(wrapper.find(".mrp-cell-editor").exists()).toBe(true));
    await wrapper.get(".mrp-cell-editor").setValue("draft");
    await wrapper.get(".mrp-cell-editor").trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(report.state?.pendingLocalChanges).toBe(true));

    await report.exportAs("pdf");
    const button = () => wrapper.get<HTMLButtonElement>(".mrp-output-recovery");
    expect(button().text()).toBe("刷新页面");
    expect(button().element.disabled).toBe(true);
    expect(wrapper.get('[role="alert"]').text()).toContain("请先保存或撤销报表修改。");
    expect(report.state?.error?.cause).toBe(cause);
    expect(reload).not.toHaveBeenCalled();

    expect(await report.undo?.()).toBe(true);
    expect(report.state?.pendingLocalChanges).toBe(false);
    expect(button().element.disabled).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    await button().trigger("click");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("discards a previous retry when a replacement report starts loading", async () => {
    const exporter = vi.fn<PdfExporter>().mockRejectedValue(Object.assign(new Error("busy"), { status: 503 }));
    const { wrapper, report } = await preview(exporter);
    await report.exportAs("pdf");
    expect(wrapper.get(".mrp-output-recovery").text()).toBe("重试导出");
    await wrapper.setProps({ reportId: "replacement" });
    await flushPromises();
    expect(wrapper.find(".mrp-output-recovery").exists()).toBe(false);
    expect(report.state?.error).toBeNull();
    expect(exporter).toHaveBeenCalledOnce();
  });
});
