import { computed, effectScope, getCurrentScope, onScopeDispose, reactive, type Ref } from "vue";
import { ReportTemplateError, validateReportTemplateDocument, type ReportTemplateDocument, type ValidationResult } from "@agile-team/mach-report";
import { stringifyValidatedTemplate } from "../source/template-serialization";

interface TemplateDocumentSnapshot {
  validation: ValidationResult;
  json?: string;
  serializationError?: unknown;
}

function capture(document: ReportTemplateDocument) {
  const value = reactive(document), scope = effectScope(true);
  const snapshot = scope.run(() => computed<TemplateDocumentSnapshot>(() => {
    const validation = validateReportTemplateDocument(value);
    if (!validation.ok) return { validation };
    try { return { validation, json: stringifyValidatedTemplate(value) }; }
    catch (cause) {
      return { serializationError: cause, validation: { ok: false, warnings: validation.warnings, errors: [{ path: "$", message: cause instanceof Error ? cause.message : String(cause) }] } };
    }
  }))!;
  return { document: value, snapshot, stop: () => scope.stop() };
}

/** Keep one live reactive capture; validate private candidates before publishing their identity. */
export function useTemplateDocumentState(document: Ref<ReportTemplateDocument>) {
  let current: ReturnType<typeof capture> | undefined;
  const snapshot = computed(() => {
    if (current?.document !== document.value) {
      current?.stop(); current = capture(document.value);
    }
    return current.snapshot.value;
  });
  function replace(candidate: ReportTemplateDocument): void {
    const next = capture(candidate);
    try {
      const result = next.snapshot.value;
      if (result.json === undefined) {
        if ("serializationError" in result) throw result.serializationError;
        throw new Error(result.validation.errors.map(issue => `${issue.path}: ${issue.message}`).join("\n"));
      }
      if (current?.document === next.document) { next.stop(); return; }
      const previous = current;
      current = next;
      previous?.stop();
      document.value = next.document;
    } catch (cause) {
      if (current !== next) next.stop();
      throw cause;
    }
  }
  // Detached captures do not accumulate effects in Vue 3.2's component scope.
  if (getCurrentScope()) onScopeDispose(() => current?.stop());
  return { snapshot, replace };
}

/** Every caller gets its own mutable copy. Hosts cannot mutate the cached editor state. */
export function copyTemplateDocumentSnapshot(snapshot: TemplateDocumentSnapshot): ReportTemplateDocument {
  if (snapshot.json === undefined) throw new ReportTemplateError(snapshot.validation.errors);
  return JSON.parse(snapshot.json) as ReportTemplateDocument;
}
