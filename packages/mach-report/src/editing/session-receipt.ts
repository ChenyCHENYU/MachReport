import type { ReportEditBatch, ReportEditResult } from "./batch";
import { sessionConcurrencyChanges, sourceDatasetKey, updateSessionRows, type ReportEditSessionPart } from "./session-data";
import type { ReportTemplate } from "../layout/paginate";
import { ReportCellEditError } from "./value";

export type EditReceipt = Pick<ReportEditResult, "revision" | "sourceToken">;

/** Own the scalar receipt before inspecting or awaiting any candidate layout. */
export function readEditReceipt(result?: void | ReportEditResult): EditReceipt | undefined {
  if (!result) return;
  if (result.conflicts?.length) throw new ReportCellEditError("conflict");
  const { revision, sourceToken } = result;
  if (revision !== undefined && typeof revision !== "string" && !Number.isFinite(revision)) throw new Error("业务修订号应为字符串或有限数字");
  if (sourceToken !== undefined && typeof sourceToken !== "string") throw new Error("来源令牌应为字符串");
  if (revision !== undefined || sourceToken !== undefined) return { revision, sourceToken };
}

/** Include declarative bindings, conditions, calculations and cross-data references.
 * A bare metadata binding only feeds the edit protocol. A trusted formula may read
 * fields through its supplied row, even when its text contains no field name.
 */
function templateReadsFields(template: ReportTemplate, fields: ReadonlySet<string>): boolean {
  const seen = new Set<object>();
  const remaining: unknown[] = [template.pages, template.repeat];
  while (remaining.length) {
    const value = remaining.pop();
    if (typeof value === "string") {
      for (const field of fields) if (value.includes(field)) return true;
      continue;
    }
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    for (const [key, child] of Object.entries(value)) {
      if (key !== "revisionField" && key !== "sourceTokenField" && key !== "imageData") remaining.push(child);
    }
  }
  return false;
}

export function applySessionReceipt(
  parts: ReportEditSessionPart[], batch: ReportEditBatch, previous: ReadonlyMap<string, EditReceipt>,
  receipt: EditReceipt | undefined, opaqueRebuild: boolean
): { parts: ReportEditSessionPart[]; metadata: ReadonlyMap<string, EditReceipt>; rebuild: boolean } {
  if (!receipt) return { parts, metadata: previous, rebuild: false };
  const datasets = new Set(batch.edits.map(edit => sourceDatasetKey(edit.source!)));
  const metadata = new Map(previous);
  for (const key of datasets) {
    const last = metadata.get(key);
    metadata.set(key, { revision: receipt.revision ?? last?.revision, sourceToken: receipt.sourceToken ?? last?.sourceToken });
  }
  const changes = sessionConcurrencyChanges(parts, datasets, receipt);
  if (!changes.length) return { parts, metadata, rebuild: false };
  const fields = new Set<string>();
  for (const { field } of changes) fields.add(field);
  // Static bindings and calculations in another report occurrence can read a
  // dataset after it has been exposed to that part by an adapter.
  const rebuild = opaqueRebuild || parts.some(part => templateReadsFields(part.template, fields));
  return { parts: updateSessionRows(parts, changes), metadata, rebuild };
}
