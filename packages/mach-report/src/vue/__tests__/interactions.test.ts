 
// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import ReportPreview from "../ReportPreview.vue";
import { createLocalFetcher } from "../local-adapter";
import { printPlans, buildPrintDocument } from "../composables/usePrintExport";
import { highlightTextNodes, clearHighlights } from "../composables/useHighlight";
import type { ReportTemplate } from "@agile-team/mach-report";

/** 两页计划：第 1 页含"合金结构钢"，第 2 页含"冷轧薄板" */
function twoPageTemplate(): ReportTemplate {
  return {
    pages: [
      {
        widthMm: 210,
        heightMm: 100,
        components: [
          { kind: "text", leftMm: 10, topMm: 10, widthMm: 100, heightMm: 8, text: "物料：合金结构钢" }
        ]
      },
      {
        widthMm: 210,
        heightMm: 100,
        components: [
          { kind: "text", leftMm: 10, topMm: 10, widthMm: 100, heightMm: 8, text: "物料：冷轧薄板" }
        ]
      }
    ]
  };
}

const localFetcher = () =>
  createLocalFetcher({ T1: { template: twoPageTemplate(), datasets: {} } });

async function mounted() {
  const wrapper = mount(ReportPreview, {
    props: { reportId: "T1", autoLoad: true, fetcher: localFetcher(), height: "400px" },
    attachTo: document.body
  });
  await vi.waitFor(() => {
    expect(wrapper.element.querySelectorAll(".mr-page").length).toBeGreaterThan(0);
  });
  return wrapper;
}

describe("交互：键盘翻页与缩放", () => {
  it("PageDown/PageUp/Home/End 翻页", async () => {
    const wrapper = await mounted();
    const vp = wrapper.element.querySelector(".mrp-body") as HTMLElement;
    vp.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true }));
    await vi.waitFor(() => expect(wrapper.text()).toMatch(/2 \/ 2/));
    vp.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    await vi.waitFor(() => expect(wrapper.text()).toMatch(/1 \/ 2/));
    wrapper.unmount();
  });

  it("首页和末页保留不能翻页的滚动按键，其他翻页动作仍生效", async () => {
    const wrapper = await mounted();
    const viewport = wrapper.get<HTMLElement>(".mrp-body").element;
    const press = (key: string) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      viewport.dispatchEvent(event);
      return event.defaultPrevented;
    };
    try {
      viewport.scrollTop = 28;
      expect(press("PageUp")).toBe(false);
      expect(press("Home")).toBe(false);
      expect(viewport.scrollTop).toBe(28);
      expect(press("PageDown")).toBe(true);
      await vi.waitFor(() => expect(wrapper.text()).toContain("2 / 2"));
      viewport.scrollTop += 32;
      const tailPosition = viewport.scrollTop;
      expect(press("PageDown")).toBe(false);
      expect(press("End")).toBe(false);
      expect(viewport.scrollTop).toBe(tailPosition);
      expect(press("PageUp")).toBe(true);
      await vi.waitFor(() => expect(wrapper.text()).toContain("1 / 2"));
    } finally { wrapper.unmount(); }
  });

  it("+/- 键缩放（transform 数值变化且模式切 raw）", async () => {
    const wrapper = await mounted();
    const vp = wrapper.element.querySelector(".mrp-body") as HTMLElement;
    const before = (wrapper.element.querySelector(".mrp-scale-inner") as HTMLElement).style.transform;
    vp.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
    await vi.waitFor(() => {
      const inner = wrapper.element.querySelector(".mrp-scale-inner") as HTMLElement;
      expect(inner.style.transform).not.toBe(before);
      expect(inner.style.transform).toMatch(/scale\(/);
    });
    wrapper.unmount();
  });

  it("缩放模式持久化到 localStorage 并恢复", async () => {
    localStorage.setItem("mach-report:ui", JSON.stringify({ zoomMode: 150 }));
    const wrapper = await mounted();
    await vi.waitFor(() => {
      const inner = wrapper.element.querySelector(".mrp-scale-inner") as HTMLElement;
      expect(inner.style.transform).toContain("1.5");
    });
    wrapper.unmount();
    localStorage.removeItem("mach-report:ui");
  });
});

describe("交互：搜索", () => {
  it("中文输入法确认候选词后才跳页并高亮", async () => {
    const wrapper = await mounted();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await wrapper.get(".mrp-search-toggle").trigger("click");
      const input = wrapper.get<HTMLInputElement>(".mrp-search-input");
      await input.trigger("compositionstart");
      input.element.value = "冷轧";
      await input.trigger("input", { isComposing: true });
      await vi.advanceTimersByTimeAsync(300);
      expect(wrapper.text()).toContain("1 / 2");
      expect(wrapper.find("mark.mrp-hit").exists()).toBe(false);
      input.element.value = "冷轧薄板";
      await input.trigger("compositionend");
      await vi.advanceTimersByTimeAsync(300);
      expect(wrapper.text()).toContain("2 / 2");
      expect(wrapper.get("mark.mrp-hit").text()).toBe("冷轧薄板");
    } finally { wrapper.unmount(); vi.useRealTimers(); }
  });
  it("Esc cancels a pending jump and restores focus until the user reopens search", async () => {
    const wrapper = await mounted();
    const toggle = wrapper.get('button[aria-label="内容搜索"]');
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await toggle.trigger("click");
      await wrapper.get(".mrp-search-input").setValue("冷轧薄板");
      await wrapper.get(".mrp-search-input").trigger("keydown", { key: "Escape" });
      await vi.advanceTimersByTimeAsync(300);
      expect(wrapper.text()).toContain("1 / 2");
      expect(wrapper.find(".mrp-search-input").exists()).toBe(false);
      expect(wrapper.find("mark.mrp-hit").exists()).toBe(false);
      expect(document.activeElement).toBe(toggle.element);
      await toggle.trigger("click");
      expect(wrapper.get<HTMLInputElement>(".mrp-search-input").element.value).toBe("冷轧薄板");
      expect(wrapper.text()).toContain("2 / 2");
    } finally { wrapper.unmount(); vi.useRealTimers(); }
  });

  it("Enter/Shift+Enter 导航，IME 不触发，Esc 关闭且 Ctrl+F 可重新聚焦", async () => {
    const wrapper = await mounted();
    const viewport = wrapper.find(".mrp-body");
    await viewport.trigger("keydown", { key: "f", ctrlKey: true });
    const input = wrapper.find<HTMLInputElement>(".mrp-search-input");
    await input.setValue("物料");
    await vi.waitFor(() => expect(wrapper.find(".mrp-search-count").text()).toBe("1/2"));
    await input.trigger("keydown", { key: "Enter", isComposing: true });
    expect(wrapper.find(".mrp-search-count").text()).toBe("1/2");
    await input.trigger("keydown", { key: "Enter" });
    expect(wrapper.find(".mrp-search-count").text()).toBe("2/2");
    await input.trigger("keydown", { key: "Enter", shiftKey: true });
    expect(wrapper.find(".mrp-search-count").text()).toBe("1/2");
    (viewport.element as HTMLElement).focus();
    await viewport.trigger("keydown", { key: "f", ctrlKey: true });
    expect(document.activeElement).toBe(input.element);
    expect(input.attributes("aria-label")).toBe("内容搜索");
    await input.trigger("keydown", { key: "Escape" });
    expect(wrapper.find(".mrp-search-input").exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.find('button[aria-label="内容搜索"]').element);
    wrapper.unmount();
  });
  it("输入关键字 → 命中计数/跳页/高亮 mark", async () => {
    const wrapper = await mounted();
    // 打开搜索并输入
    const toggle = wrapper.find('button[aria-label="内容搜索"]');
    await toggle.trigger("click");
    const input = wrapper.element.querySelector(".mrp-search-input") as HTMLInputElement;
    input.value = "冷轧薄板";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => {
      expect(wrapper.text()).toMatch(/1\/1/);
    });
    // 跳到命中页（第 2 页）并出现高亮
    await vi.waitFor(() => {
      expect(wrapper.text()).toMatch(/2 \/ 2/);
      expect(wrapper.element.querySelectorAll("mark.mrp-hit").length).toBeGreaterThan(0);
    });
    wrapper.unmount();
  });

  it("清空关键字清除高亮", async () => {
    const wrapper = await mounted();
    const toggle = wrapper.find('button[aria-label="内容搜索"]');
    await toggle.trigger("click");
    const input = wrapper.element.querySelector(".mrp-search-input") as HTMLInputElement;
    input.value = "合金";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(wrapper.element.querySelectorAll("mark.mrp-hit").length).toBe(1));
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(wrapper.element.querySelectorAll("mark.mrp-hit").length).toBe(0));
    wrapper.unmount();
  });

  it("变更关键字不残留旧高亮（先清后套，防嵌套 mark）", async () => {
    vi.useFakeTimers();
    try {
      const wrapper = await mounted();
      const toggle = wrapper.find('button[aria-label="内容搜索"]');
      await toggle.trigger("click");
      const input = wrapper.element.querySelector(".mrp-search-input") as HTMLInputElement;
      input.value = "合金";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(300);
      await vi.waitFor(() => expect(wrapper.element.querySelectorAll("mark.mrp-hit").length).toBe(1));
      // 收窄查询："合金" → "合金结构钢"：旧 1 处 mark 应替换为新 1 处（而非 2 处嵌套）
      input.value = "合金结构钢";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(300);
      await vi.waitFor(() => {
        const marks = wrapper.element.querySelectorAll("mark.mrp-hit");
        expect(marks.length).toBe(1);
        expect(marks[0]!.textContent).toBe("合金结构钢");
      });
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("useHighlight", () => {
  it("多次命中包裹多个 mark，clear 还原文本", () => {
    const el = document.createElement("div");
    el.textContent = "钢钢钢";
    expect(highlightTextNodes(el, "钢")).toBe(3);
    expect(el.querySelectorAll("mark.mrp-hit")).toHaveLength(3);
    clearHighlights(el);
    expect(el.textContent).toBe("钢钢钢");
    expect(el.querySelectorAll("mark")).toHaveLength(0);
  });
});

describe("printPlans 批量打印（合并文档）", () => {
  it("多计划合并为一个打印文档（页数相加，纸张规则分组）", () => {
    const planA = {
      schemaVersion: "t",
      pages: [
        { pageWidthMm: 210, pageHeightMm: 297, components: [] },
        { pageWidthMm: 210, pageHeightMm: 297, components: [] }
      ]
    };
    const planB = {
      schemaVersion: "t",
      pages: [{ pageWidthMm: 297, pageHeightMm: 210, components: [] }]
    };
    const merged = { schemaVersion: "batch", pages: [...planA.pages, ...planB.pages] };
    const { head, pageChunks } = buildPrintDocument(merged as never);
    expect(pageChunks).toHaveLength(3);
    expect(head).toContain("p210x297");
    expect(head).toContain("p297x210");
    expect(typeof printPlans).toBe("function");
  });
});

describe("缩略图侧栏", () => {
  it("开关打开渲染页槽（占位即可，无 2D 环境时保留占位框）", async () => {
    const wrapper = await mounted();
    const thumbsBtn = wrapper.findAll("button").find((b) => b.text().includes("缩略图"))!;
    await thumbsBtn.trigger("click");
    await vi.waitFor(() => {
      const boxes = wrapper.element.querySelectorAll("[data-thumb]");
      expect(boxes.length).toBe(2);
    });
    wrapper.unmount();
  });
  it("缩略图使用具名按钮并声明当前页", async () => {
    const wrapper = await mounted();
    await wrapper.findAll("button").find((button) => button.text().includes("缩略图"))!.trigger("click");
    await vi.waitFor(() => expect(wrapper.findAll("button.mrp-thumb")).toHaveLength(2));
    const thumbs = wrapper.findAll("button.mrp-thumb");
    expect(thumbs[0]!.attributes("aria-label")).toBe("缩略图 · 1 / 2");
    expect(thumbs[0]!.attributes("aria-current")).toBe("page");
    await thumbs[1]!.trigger("click");
    expect(thumbs[1]!.attributes("aria-current")).toBe("page");
    expect(thumbs[0]!.attributes("aria-current")).toBeUndefined();
    wrapper.unmount();
  });
});
