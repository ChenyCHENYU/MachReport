import type { ReportTemplateDocument } from "../source/template-registry";
import type { TemplateToolDraft } from "./draft-storage";

interface PendingJson {
  text: string;
  revision?: string;
}
export interface TemplateHistoryState {
  document: Omit<ReportTemplateDocument, "revision">;
  json?: PendingJson;
  tools: Record<string, TemplateToolDraft>;
}
interface TemplateHistoryDocument { readonly encoded: string }

/** Persistence revisions belong to the current baseline, outside reversible content. */
export function serializeTemplateHistoryDocument(document: ReportTemplateDocument): TemplateHistoryDocument {
  return { encoded: JSON.stringify({ document: { ...document, revision: undefined } }) };
}

/** Both parts are complete JSON.stringify object envelopes; their contents are never rewritten. */
export function serializeTemplateHistoryParts(document: TemplateHistoryDocument, tools: Record<string, TemplateToolDraft>, json?: PendingJson): string {
  const context = JSON.stringify({ tools, json });
  if (document.encoded === "{}") return context;
  if (context === "{}") return document.encoded;
  return `${document.encoded.slice(0, -1)},${context.slice(1)}`;
}

export function serializeTemplateHistory(
  document: ReportTemplateDocument,
  tools: Record<string, TemplateToolDraft>,
  json?: PendingJson,
): string {
  return serializeTemplateHistoryParts(serializeTemplateHistoryDocument(document), tools, json);
}

export function restoreTemplateHistoryDocument(
  state: TemplateHistoryState,
  baseline: ReportTemplateDocument,
): ReportTemplateDocument {
  const document: ReportTemplateDocument = { ...baseline, ...state.document, id: baseline.id };
  if (state.document.description === undefined) delete document.description;
  if (baseline.revision === undefined) delete document.revision;
  else document.revision = baseline.revision;
  return document;
}
