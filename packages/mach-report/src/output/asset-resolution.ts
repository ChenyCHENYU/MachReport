import type { AssetRenderBudget, AssetRenderOptions, ComponentImageContext, ImageComponentKind, ResolvePlanAssetsOptions } from "./assets";
import { assertBoundedRenderTree } from "../schema/component-tree";
import type { GridCell, PlanComponent, PlanPage, RenderPlan } from "../schema/render-plan";
import { OutputFidelityError, type OutputDiagnostic } from "./capabilities";
import { createDiagnosticCollector } from "./diagnostic-collector";
import { notifyOutputDiagnostic } from "./diagnostic-notification";
import { forwardOutputAbort, waitForOutput, assertOutputActive } from "./progress";
import { assetImageInspector, base64ByteLength, ImageMediaError, type createImageMediaInspector } from "./media";
import { outputPageRange, type OutputPageRange } from "./page-range";

export class OutputAssetError extends Error {
  readonly diagnostic: OutputDiagnostic;
  readonly cause: unknown;
  constructor(diagnostic: OutputDiagnostic, cause?: unknown) {
    super(diagnostic.message);
    this.name = "OutputAssetError";
    this.diagnostic = diagnostic;
    this.cause = cause;
  }
}

interface AssetState {
  options: ResolvePlanAssetsOptions;
  controller: AbortController;
  deadline: number;
  diagnostics: ReturnType<typeof createDiagnosticCollector<OutputDiagnostic>>;
  inspectImage: ReturnType<typeof createImageMediaInspector>;
  rendered: number;
  bytes: number;
  budget: Required<AssetRenderBudget>;
  cache: WeakMap<PlanComponent, Promise<string | undefined>>;
  active?: Omit<ComponentImageContext, "signal">;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

function assetBudget(options: ResolvePlanAssetsOptions): Required<AssetRenderBudget> {
  const result = { maxAssets: 1000, maxImageBytes: 32 * 1024 * 1024, maxTotalImageBytes: 128 * 1024 * 1024, maxDurationMs: 30_000, ...options.assetBudget };
  for (const [key, value] of Object.entries(result)) {
    if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) throw new RangeError(`${key} must be a positive safe integer at most 2147483647.`);
  }
  return result;
}

function imageBytes(data: string): number {
  const match = /^data:image\/[a-z0-9.+-]+(;base64)?,(.*)$/is.exec(data);
  if (!match) throw new TypeError("Asset renderers must return an image data URL.");
  if (match[1]) return base64ByteLength(match[2]!);
  return new TextEncoder().encode(decodeURIComponent(match[2]!)).byteLength;
}

function issue(state: AssetState, context: Omit<ComponentImageContext, "signal">, code: "asset-render-failed" | "asset-budget-exceeded", message: string, cause?: unknown): undefined {
  const diagnostic: OutputDiagnostic = { code, message, severity: "warning", format: state.options.format ?? "dom", pageIndex: context.pageIndex, componentIndex: context.componentIndex, componentPath: context.componentPath, kind: context.component.kind, nid: context.component.nid };
  state.diagnostics.push(diagnostic);
  notifyOutputDiagnostic(diagnostic, { ...state.options, signal: state.controller.signal });
  if (state.options.assetFailure !== "placeholder") throw new OutputAssetError(diagnostic, cause);
  return undefined;
}

export function assetRendererFor(options: AssetRenderOptions, component: PlanComponent) {
  return options.assetRegistry?.rendererFor(component) ?? options.assetRenderers?.[component.kind as ImageComponentKind];
}

async function renderImage(state: AssetState, component: PlanComponent, context: Omit<ComponentImageContext, "signal">): Promise<string | undefined> {
  const renderer = assetRendererFor(state.options, component);
  if (component.imageData || !renderer) return component.imageData;
  if (++state.rendered > state.budget.maxAssets) return issue(state, context, "asset-budget-exceeded", "Output exceeded the asset count budget.");
  let image: string;
  try {
    state.active = context;
    const { signal } = state.controller;
    checkAssetDeadline(state);
    image = await waitForOutput(renderer({ ...context, signal }), signal);
    checkAssetDeadline(state);
    if (image.length > state.budget.maxImageBytes * 4 + 1024) return issue(state, context, "asset-budget-exceeded", "Output exceeded the image payload byte budget.");
    const bytes = imageBytes(image);
    if (bytes > state.budget.maxImageBytes || state.bytes + bytes > state.budget.maxTotalImageBytes) return issue(state, context, "asset-budget-exceeded", "Output exceeded the encoded image byte budget.");
    if (/^data:image\/(png|jpe?g);base64,/i.test(image)) state.inspectImage(image);
    state.bytes += bytes;
  } catch (error) {
    if (state.controller.signal.aborted || error instanceof OutputAssetError || error instanceof ImageMediaError && error.code === "image-budget-exceeded") throw error;
    return issue(state, context, "asset-render-failed", `Asset renderer failed for ${component.kind}; output was not silently omitted.`, error);
  }
  return image;
}

// Synchronous renderers and long microtask chains can finish before the timeout callback runs.
function checkAssetDeadline(state: AssetState): void {
  if (Date.now() >= state.deadline) timeoutAssets(state);
  throwIfAborted(state.controller.signal);
}

function timeoutAssets(state: AssetState): void {
  const { controller, active: context } = state;
  if (controller.signal.aborted) return;
  if (!context) { controller.abort(new Error("Asset rendering exceeded maxDurationMs.")); return; }
  const diagnostic: OutputDiagnostic = { code: "asset-budget-exceeded", message: "Asset rendering exceeded maxDurationMs.", severity: "warning", format: state.options.format ?? "dom", pageIndex: context.pageIndex, componentIndex: context.componentIndex, componentPath: context.componentPath, kind: context.component.kind, nid: context.component.nid };
  state.diagnostics.push(diagnostic);
  try { notifyOutputDiagnostic(diagnostic, { ...state.options, signal: controller.signal }); }
  catch (error) { controller.abort(error); return; }
  controller.abort(new OutputAssetError(diagnostic));
}

async function resolveCell(state: AssetState, cell: GridCell | null, context: Omit<ComponentImageContext, "signal">, path: readonly number[], ancestors: ReadonlySet<PlanComponent>): Promise<GridCell | null> {
  if (!cell?.children?.length) return cell;
  const children: PlanComponent[] = [];
  for (const [index, component] of cell.children.entries()) {
    children.push(await resolveComponent(state, component, { ...context, component, componentPath: [...path, index] }, ancestors));
  }
  return children.some((component, index) => component !== cell.children![index]) ? { ...cell, children } : cell;
}

async function resolveComponent(state: AssetState, component: PlanComponent, context: Omit<ComponentImageContext, "signal">, ancestors: ReadonlySet<PlanComponent>): Promise<PlanComponent> {
  throwIfAborted(state.controller.signal);
  if (ancestors.has(component)) throw new TypeError("Cyclic grid children cannot be rendered.");
  let pending = state.cache.get(component);
  if (!pending) { pending = renderImage(state, component, context); state.cache.set(component, pending); }
  const imageData = await pending;
  throwIfAborted(state.controller.signal);
  let grid = component.grid;
  if (grid) {
    const visited = new Set(ancestors).add(component);
    const cells: (GridCell | null)[][] = [];
    for (const [rowIndex, row] of grid.cells.entries()) {
      if (!row.some(cell => cell?.children?.length)) { cells.push(row); continue; }
      const next: (GridCell | null)[] = [];
      for (const [columnIndex, cell] of row.entries()) next.push(cell?.children?.length ? await resolveCell(state, cell, context, [...context.componentPath, rowIndex, columnIndex], visited) : cell);
      cells.push(next.some((cell, index) => cell !== row[index]) ? next : row);
    }
    if (cells.some((row, ri) => row !== grid!.cells[ri])) grid = { ...grid, cells };
  }
  return imageData !== component.imageData || grid !== component.grid ? { ...component, imageData, grid } : component;
}

function inspectExistingMedia(components: Iterable<PlanComponent>, inspect: ReturnType<typeof createImageMediaInspector>, signal?: AbortSignal): void {
  for (const component of components) {
    assertOutputActive(signal);
    if (component.imageData && /^data:image\/(png|jpe?g);base64,/i.test(component.imageData)) {
      try { inspect(component.imageData); }
      catch (error) { if (!(error instanceof ImageMediaError) || error.code === "image-budget-exceeded") throw error; }
    }
  }
}
function prepareAssetInspection(plan: RenderPlan, options: ResolvePlanAssetsOptions, range: OutputPageRange) {
  const collection = { components: new Set<PlanComponent>(), invalidContainer: undefined as string | undefined };
  assertBoundedRenderTree(plan, collection, range);
  const budget = assetBudget(options);
  const inspectImage = assetImageInspector(options);
  if (collection.invalidContainer) throw new TypeError(`${collection.invalidContainer}: 组件树容器应为数组`);
  inspectExistingMedia(collection.components, inspectImage, options.signal);
  return { budget, inspectImage };
}
function assertAssetFidelity(state: AssetState): void {
  if (state.options.fidelity === "strict" && state.diagnostics.total) throw new OutputFidelityError(state.diagnostics.entries, state.options.diagnosticLimit === undefined ? undefined : state.diagnostics.snapshot());
}

/** A virtualized page keeps its source index without copying the entire report's page array. */
export async function resolvePageAssets(plan: RenderPlan, index: number, options: ResolvePlanAssetsOptions): Promise<PlanPage> {
  let result = plan.pages[index]!;
  await resolveAssetPages(plan, { ...options, start: index, end: index }, (_, page) => { result = page; });
  return result;
}

export async function resolveAssetPages(plan: RenderPlan, options: ResolvePlanAssetsOptions, changed: (index: number, page: PlanPage) => void) {
  assertOutputActive(options.signal);
  const diagnostics = createDiagnosticCollector<OutputDiagnostic>(options.diagnosticLimit);
  const range = outputPageRange(plan.pages.length, options);
  const { budget, inspectImage } = prepareAssetInspection(plan, options, range);
  if (options.signal?.aborted) throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
  if (!options.assetRegistry && !Object.keys(options.assetRenderers ?? {}).length) return diagnostics;
  const controller = new AbortController();
  const stopForwarding = forwardOutputAbort(options.signal, controller);
  const state: AssetState = { options, controller, deadline: Date.now() + budget.maxDurationMs, diagnostics, rendered: 0, bytes: 0, budget, cache: new WeakMap(), inspectImage };
  const timer = setTimeout(() => timeoutAssets(state), budget.maxDurationMs);
  try {
    for (let pageIndex = range.start; pageIndex <= range.end; pageIndex++) {
      const page = plan.pages[pageIndex]!;
      const components: PlanComponent[] = [];
      for (const [componentIndex, component] of page.components.entries()) components.push(await resolveComponent(state, component, { component, pageIndex, componentIndex, componentPath: [] }, new Set()));
      if (components.some((component, index) => component !== page.components[index])) {
        changed(pageIndex, { ...page, components });
      }
      checkAssetDeadline(state);
    }
    throwIfAborted(controller.signal);
    assertAssetFidelity(state);
    return diagnostics;
  } finally { clearTimeout(timer); stopForwarding(); }
}
