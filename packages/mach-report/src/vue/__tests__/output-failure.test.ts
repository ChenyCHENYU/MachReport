import { describe, expect, it } from "vitest";
import { classifyOutputFailure, markOutputModuleLoadFailure } from "../composables/output-failure";

const wrapping = (cause: unknown) => Object.assign(new Error("Export failed"), { cause });

describe("Output failure recovery", () => {
  it.each([
    "Failed to fetch dynamically imported module: https://report.example/chunk.js",
    "error loading dynamically imported module: https://report.example/chunk.js",
    "Importing a module script failed.",
    "Loading chunk 31 failed.\n(error: https://report.example/chunk.js)",
    "Unable to preload CSS for /assets/report.css"
  ])("offers refresh for the module loading error %s", (message) => {
    expect(classifyOutputFailure(wrapping(new TypeError(message)), true)).toBe("reload");
    expect(classifyOutputFailure(wrapping(new TypeError(message)), false)).toBe("reload");
  });

  it("preserves thrown identity and distinguishes a generic error at the lazy import boundary", () => {
    const loadFailure = new TypeError("Load failed");
    expect(classifyOutputFailure(loadFailure, true)).toBeUndefined();
    expect(markOutputModuleLoadFailure(loadFailure)).toBe(loadFailure);
    expect(classifyOutputFailure(wrapping(loadFailure), true)).toBe("reload");
    const programError = new TypeError("Cannot read properties of undefined");
    expect(markOutputModuleLoadFailure(programError)).toBe(programError);
    expect(classifyOutputFailure(programError, false)).toBeUndefined();
    expect(classifyOutputFailure({ code: "output-module-load" })).toBe("reload");
    expect(classifyOutputFailure({ name: "ChunkLoadError" })).toBe("reload");
    expect(classifyOutputFailure({ code: "CSS_CHUNK_LOAD_FAILED" })).toBe("reload");
  });

  it.each([408, 429, 502, 503, 504])("allows retry for structured transport HTTP %i", (status) => {
    expect(classifyOutputFailure(wrapping({ name: "AxiosError", response: { status } }), true)).toBe("retry");
    expect(classifyOutputFailure({ statusCode: status }, true)).toBe("retry");
    expect(classifyOutputFailure(wrapping(wrapping(new Error(`字体请求返回 HTTP ${status}`))), true)).toBe("retry");
  });

  it("allows retry for network loss, a temporary stack error or a busy queue", () => {
    expect(classifyOutputFailure(wrapping(new TypeError("Failed to fetch")), false)).toBe("retry");
    expect(classifyOutputFailure(new DOMException("NetworkError when attempting to fetch resource.", "NetworkError"), false)).toBe("retry");
    expect(classifyOutputFailure({ code: "ERR_NETWORK" }, false)).toBe("retry");
    expect(classifyOutputFailure({ code: "ERR_NETWORK" }, true)).toBeUndefined();
    expect(classifyOutputFailure(wrapping({ code: "ECONNRESET" }), true)).toBe("retry");
    expect(classifyOutputFailure({ name: "PlanLoadError", message: "HTTP 503 /api/reports/export" }, true)).toBe("retry");
    expect(classifyOutputFailure({ name: "ReportRuntimeError", code: "queue-full" }, true)).toBe("retry");
  });

  it("keeps deterministic problems, cancellations and unrecognized failures in details", () => {
    const generic = new TypeError("Failed to fetch");
    const misleading = new TypeError("Failed to fetch dynamically imported module: /font.ttf");
    for (const cause of [
      { code: "budget", cause: misleading }, { code: "config", cause: generic },
      { code: "output-fidelity", cause: misleading }, { name: "OutputFidelityError", cause: generic },
      { diagnostic: { code: "asset-budget" }, cause: generic }, { code: "timeout", name: "ReportRuntimeError" },
      { name: "AbortError", cause: { code: "ECONNRESET" } }, { code: "ERR_CANCELED", status: 503 },
      { status: 401, cause: generic }, { response: { status: 404 }, cause: misleading }, { statusCode: 500 },
      Object.assign(new TypeError("Load failed"), { cause: new Error("字体请求返回 HTTP 404") }),
      new Error("字体 URL 返回 HTML 页面（可能是 SPA 路由回退），不是字体文件"),
      new Error("字体结构无效或不含可嵌入的单字体"), new TypeError("Failed to fetch a business export report"),
      "Failed to fetch dynamically imported module: /chunk.js", null
    ]) expect(classifyOutputFailure(cause, false)).toBeUndefined();
    expect(classifyOutputFailure(generic, true)).toBeUndefined();
  });

  it("tolerates malformed causes without throwing or walking cyclic chains", () => {
    const cycle: { cause?: unknown } = {};
    cycle.cause = cycle;
    expect(classifyOutputFailure(cycle)).toBeUndefined();
    const inaccessible = Object.defineProperty({}, "name", { get() { throw new Error("inaccessible"); } });
    expect(classifyOutputFailure(inaccessible)).toBeUndefined();
    expect(markOutputModuleLoadFailure(inaccessible)).toBe(inaccessible);
  });
});
