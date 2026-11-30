import { reportCellEditKey, type RenderPlan, type ReportCellContext, type ReportCellEdit, type ReportEditResult, type ReportQueryContext, type ReportQuerySource } from "@agile-team/mach-report";
import { createReportCellIndex } from "../../editing/context";
import { readProviderSaveBaseline, type ProviderSaveBaseline } from "../provider-editing-scope";
import { createEditAddressResolver, type EditCellIdentity } from "./edit-recalculation";

type Version = Pick<ReportEditResult, "revision" | "sourceToken">;
interface SavedReceipt extends Version { providerBaseline?: ProviderSaveBaseline }
type SavedEdit = EditCellIdentity & Pick<ReportCellEdit, "previousValue">;
export interface SavedPreviewEvidence { edits: readonly SavedEdit[]; receipt: SavedReceipt }
const versionFields = ["revision", "sourceToken"] as const;

export function captureSavedPreviewReceipt(result: void | ReportEditResult): SavedReceipt {
  const revision = result?.revision, sourceToken = result?.sourceToken;
  return {
    revision: typeof revision === "string" || typeof revision === "number" && Number.isFinite(revision) ? revision : undefined,
    sourceToken: typeof sourceToken === "string" ? sourceToken : undefined,
    providerBaseline: readProviderSaveBaseline(result)
  };
}

export function captureSavedPreviewEvidence(edits: readonly ReportCellEdit[], receipt: SavedReceipt): SavedPreviewEvidence {
  return { edits: edits.map(({ address, source, table, previousValue }) => ({ address, source, table, previousValue })), receipt };
}

type VersionCheck = "old" | "acknowledged" | "changed" | "unknown";
function compareVersion(previous: Version | undefined, next: Version | undefined, receipt: Version): VersionCheck {
  let state: VersionCheck = "unknown";
  for (const key of versionFields) {
    const acknowledged = receipt[key], baseline = previous?.[key], read = next?.[key];
    if (acknowledged === undefined || acknowledged === baseline || read === undefined) continue;
    if (read === baseline) return "old";
    if (read === acknowledged) state = "acknowledged";
    else if (baseline !== undefined && state === "unknown") state = "changed";
  }
  return state;
}

function sourceVersions(context: Readonly<ReportQueryContext>) {
  if (context.reportIds.length === 1) return (_scope: unknown) => context.sources[0];
  const sources = new Map(context.sources.map(source => [source.reportScope, source]));
  return (scope: unknown) => typeof scope === "string" ? sources.get(scope) : undefined;
}

function matchingProviderBaseline(context: Readonly<ReportQueryContext>, source: Readonly<ReportQuerySource> | undefined, baseline: ProviderSaveBaseline | undefined): ProviderSaveBaseline | undefined {
  if (!source || !baseline || source.reportId !== baseline.reportId) return;
  const params = context.reportParams?.[source.reportIndex] ?? context.params;
  const keys = Object.keys(params);
  if (keys.length === Object.keys(baseline.params).length && keys.every(key => params[key] === baseline.params[key])) return baseline;
}

function oldCell(edit: SavedEdit, cell: ReportCellContext, receipt: Version): boolean {
  const version = compareVersion(edit.source, cell.source, receipt);
  return version === "old" || version === "unknown" && Object.is(edit.previousValue, cell.value);
}

/** Check affected sources only. Unavailable metadata and removed rows cannot establish an older version. */
export function hasOldSavedPreviewData(previous: { plan: RenderPlan; context: Readonly<ReportQueryContext> }, next: { plan: RenderPlan; context: Readonly<ReportQueryContext> }, evidence: SavedPreviewEvidence): boolean {
  const previousVersion = sourceVersions(previous.context), nextVersion = sourceVersions(next.context);
  const cells = createReportCellIndex(next.plan, false);
  let locate: ReturnType<typeof createEditAddressResolver> | undefined;
  for (const edit of evidence.edits) {
    const scope = previous.plan.pages[edit.address.pageIndex]?.meta?.reportScope;
    const before = previousVersion(scope), read = nextVersion(scope);
    const baseline = matchingProviderBaseline(previous.context, before ?? read, evidence.receipt.providerBaseline);
    const version = compareVersion(baseline ?? before, read, evidence.receipt);
    if (version === "old" || baseline && compareVersion(before, read, evidence.receipt) === "old") return true;
    if (version === "acknowledged" || baseline && version === "changed") continue;
    const direct = cells.resolve(edit.address);
    if (direct && reportCellEditKey(direct) === reportCellEditKey(edit)) {
      if (oldCell(edit, direct, evidence.receipt)) return true;
      continue;
    }
    locate ??= createEditAddressResolver(next.plan, cells);
    for (const address of locate.all(edit)) {
      const cell = cells.resolve(address);
      if (cell && oldCell(edit, cell, evidence.receipt)) return true;
    }
  }
  return false;
}
