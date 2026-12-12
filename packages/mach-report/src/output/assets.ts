import type { PlanComponent, PlanPage, RenderPlan } from "../schema/render-plan";
import type { OutputDiagnostic, OutputDiagnosticOptions, OutputFormat } from "./capabilities";
import type { DiagnosticSummary } from "./diagnostic-collector";
import type { ImageMediaOptions } from "./media";
import { resolveAssetPages } from "./asset-resolution";
export { OutputAssetError } from "./asset-resolution";

export type ImageComponentKind = "image" | "chart" | "barcode" | "qrcode";

export interface ComponentImageContext {
  readonly component: Readonly<PlanComponent>;
  readonly pageIndex: number;
  readonly componentIndex: number;
  readonly componentPath: readonly number[];
  readonly signal: AbortSignal;
}

export type ComponentImageRenderer = (context: ComponentImageContext) => string | Promise<string>;
export interface ComponentAssetRegistry {
  rendererFor(component: Readonly<PlanComponent>): ComponentImageRenderer | undefined;
  hasExtension(id: string, version: string, kind: string): boolean;
}

export interface AssetRenderBudget {
  /** Maximum newly rendered assets, default 1000. Existing imageData is kept unchanged. */
  maxAssets?: number;
  /** Maximum image payload bytes per new asset, default 32 MiB. */
  maxImageBytes?: number;
  /** Maximum total image payload bytes for new assets, default 128 MiB. */
  maxTotalImageBytes?: number;
  /** Wall-clock budget, including adapters that ignore AbortSignal. Default 30 seconds. */
  maxDurationMs?: number;
}

export interface AssetRenderOptions extends OutputDiagnosticOptions, ImageMediaOptions {
  assetRenderers?: Partial<Record<ImageComponentKind, ComponentImageRenderer>>;
  /** Explicit id/version registry; unbound components continue using assetRenderers by kind. */
  assetRegistry?: ComponentAssetRegistry;
  assetBudget?: AssetRenderBudget;
  /** Default throw prevents an incomplete export; placeholder retains the component and emits diagnostics. */
  assetFailure?: "throw" | "placeholder";
  signal?: AbortSignal;
}

export interface ResolvePlanAssetsOptions extends AssetRenderOptions {
  /** Only labels diagnostics; no output library is imported. Default dom. */
  format?: OutputFormat;
  start?: number;
  end?: number;
}

/** Resolve optional third-party chart/barcode/QR adapters once, before any output backend. Input stays immutable. */
export async function resolvePlanAssets(plan: RenderPlan, options: ResolvePlanAssetsOptions = {}): Promise<{ plan: RenderPlan; diagnostics: OutputDiagnostic[]; diagnosticSummary?: DiagnosticSummary<OutputDiagnostic> }> {
  let pages: PlanPage[] | undefined;
  const diagnostics = await resolveAssetPages(plan, options, (index, page) => {
    pages ??= [...plan.pages];
    pages[index] = page;
  });
  return {
    plan: pages ? { ...plan, pages } : plan,
    diagnostics: diagnostics.entries,
    ...(options.diagnosticLimit === undefined ? {} : { diagnosticSummary: diagnostics.snapshot() })
  };
}
