// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { TemplateComponent } from "../../index";
import { describeTemplateComponents } from "../component-directory";
import { TEMPLATE_EDITOR_MESSAGES } from "../messages";

const geometry = { leftMm: 1, topMm: 1, widthMm: 30, heightMm: 8 };

describe("meaningful designer component names", () => {
  it("uses localized kinds with static text, table titles/datasets, and declared binding labels", () => {
    const components: TemplateComponent[] = [
      { ...geometry, kind: "text", text: "  生产\n日报  " },
      { ...geometry, kind: "list", dataset: "detail", title: "实绩明细", rowHeightMm: 6, columns: [] },
      { ...geometry, kind: "list", dataset: "costs", rowHeightMm: 6, columns: [] },
      { ...geometry, kind: "qrcode", binding: { field: "trace" } },
      { ...geometry, kind: "barcode", binding: { field: "serial" } },
      { ...geometry, kind: "text", binding: { field: "unlabeled" } },
    ];
    const names = describeTemplateComponents(components, { ...TEMPLATE_EDITOR_MESSAGES, insertQrcode: "QR Symbol" }, {
      fields: [{ field: "trace", type: "text", label: "产品追溯码" }, { field: "unlabeled", type: "text", label: "" }],
    });
    expect(names).toEqual([
      { index: 0, name: "文本 · 生产 日报" }, { index: 1, name: "明细表 · 实绩明细" },
      { index: 2, name: "明细表 · costs" }, { index: 3, name: "QR Symbol · 产品追溯码" },
      { index: 4, name: "条形码 · serial" }, { index: 5, name: "文本 · unlabeled" },
    ]);
  });

  it("keeps empty/decorative names concise and bounds long content without scanning sample rows", () => {
    const components: TemplateComponent[] = [
      { ...geometry, kind: "text", text: "文本" }, { ...geometry, kind: "rect" },
      { ...geometry, kind: "text", text: " " }, { ...geometry, kind: "image", text: "x".repeat(500) },
      { ...geometry, kind: "chart", chartBinding: { dataset: "costs", categoryField: "kind", type: "bar", measures: [{ field: "amount", op: "sum" }], title: "成本结构" } },
    ];
    expect(describeTemplateComponents(components, TEMPLATE_EDITOR_MESSAGES).map(item => item.name)).toEqual([
      "文本", "矩形", "文本", `图片 · ${"x".repeat(60)}`, "图表 · 成本结构",
    ]);
  });
});
