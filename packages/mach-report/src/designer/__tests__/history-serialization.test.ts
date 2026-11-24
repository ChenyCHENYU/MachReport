// @vitest-environment node
import { computed, ref } from "vue";
import { describe, expect, it } from "vitest";
import { createTableTemplate, defineReportTemplate, type ReportTemplateDocument } from "../../index";
import type { TemplateToolDraft } from "../draft-storage";
import { restoreTemplateHistoryDocument, serializeTemplateHistory, serializeTemplateHistoryDocument, serializeTemplateHistoryParts, type TemplateHistoryState } from "../template-history-state";
import { useTemplateHistory } from "../useTemplateHistory";

const document = () => defineReportTemplate({ id: "parts", name: "Report \"{},\\\n😀", revision: "7", template: createTableTemplate({ columns: [{ field: "id", header: "ID" }] }) });
const previousEncoding = (value: ReportTemplateDocument, tools: Record<string, TemplateToolDraft>, json?: { text: string; revision?: string }) => JSON.stringify({ document: { ...value, revision: undefined }, tools, json });

describe("cached history document encoding", () => {
  it("keeps byte-identical object frames for escaped content, pending JSON and omitted fields", () => {
    const value = document(); value.description = undefined;
    const tools = Object.fromEntries([["__proto__", { baseline: "{}", value: "{invalid \\\"😀" }], ["rules:0:0", { baseline: "\n\r", value: "</script>{\"document\":null}" }]]);
    for (const current of [{}, tools]) for (const json of [undefined, { text: "{ invalid JSON" }, { text: "\"quoted\"\n", revision: "7" }]) {
      const expected = previousEncoding(value, current, json);
      expect(serializeTemplateHistoryParts(serializeTemplateHistoryDocument(value), current, json)).toBe(expected);
      expect(serializeTemplateHistory(value, current, json)).toBe(expected);
      const state = JSON.parse(expected) as TemplateHistoryState;
      expect(state.document).not.toHaveProperty("revision");
      expect(restoreTemplateHistoryDocument(state, { ...value, revision: "latest" }).revision).toBe("latest");
    }
  });

  it("preserves JSON.stringify field-key and omission semantics without rewriting document text", () => {
    const value = document();
    const tools = { toJSON(key: string) { return key === "tools" ? { declaration: "kept" } : undefined; } } as unknown as Record<string, TemplateToolDraft>;
    expect(serializeTemplateHistory(value, tools)).toBe(previousEncoding(value, tools));
    const omitted = { ...value, toJSON(key: string) { return key === "document" ? undefined : value; } };
    expect(serializeTemplateHistory(omitted, tools)).toBe(previousEncoding(omitted, tools));
    const missingTools = undefined as unknown as Record<string, TemplateToolDraft>;
    expect(serializeTemplateHistory(value, missingTools)).toBe(previousEncoding(value, missingTools));
    expect(serializeTemplateHistory(omitted, missingTools)).toBe("{}");
  });

  it("excludes persistence revisions and observes nested invalid draft changes through reactive serialization", () => {
    const draft = ref(document()), encoded = computed(() => serializeTemplateHistoryDocument(draft.value));
    const initial = serializeTemplateHistoryParts(encoded.value, {});
    draft.value.revision = "8";
    expect(serializeTemplateHistoryParts(encoded.value, {})).toBe(initial);
    draft.value.name = ""; draft.value.template.pages[0]!.widthMm = -1;
    const invalid = serializeTemplateHistoryParts(encoded.value, {}, { text: "{incomplete", revision: "8" });
    const state = JSON.parse(invalid) as TemplateHistoryState;
    expect(state.document.name).toBe(""); expect(state.document.template.pages[0]!.widthMm).toBe(-1);
    expect(restoreTemplateHistoryDocument(state, { ...document(), revision: "9" })).toMatchObject({ name: "", revision: "9" });
    draft.value.template.pages[0]!.widthMm = 101;
    expect(serializeTemplateHistoryParts(encoded.value, {})).not.toBe(invalid);
  });

  it("retains exact 300-operation histories inside the original count/byte limits and clears them on reset", () => {
    const draft = ref(document());
    for (let index = 0; index < 4; index++) draft.value.template.pages[0]!.components.push({ kind: "image", leftMm: 0, topMm: 0, widthMm: 1, heightMm: 1, imageData: `asset-${index}-${"image".repeat(1500)}` });
    const encoded = computed(() => serializeTemplateHistoryDocument(draft.value));
    const states = [serializeTemplateHistoryParts(encoded.value, {})], budget = { entries: 100, bytes: 16 * 1024 * 1024 };
    const history = useTemplateHistory(states[0]!, budget);
    let peakBytes = history.retainedBytes.value;
    for (let index = 1; index <= 300; index++) {
      if (index % 5 === 0) draft.value.description = `metadata-${index}`;
      const tools = { params: { baseline: "{}", value: JSON.stringify({ text: `tool-${index}` }) } };
      const state = serializeTemplateHistoryParts(encoded.value, tools, index % 3 ? undefined : { text: `{incomplete-${index}`, revision: "7" });
      expect(state).toBe(previousEncoding(draft.value, tools, index % 3 ? undefined : { text: `{incomplete-${index}`, revision: "7" }));
      states.push(state); history.record(state, { pageIndex: 0, componentIndices: [0, 1, 2, 3] });
      peakBytes = Math.max(peakBytes, history.retainedBytes.value);
    }
    expect(peakBytes).toBeLessThanOrEqual(budget.bytes);
    // Rolling pruning must not turn every retained edit into a full snapshot.
    expect(peakBytes).toBeLessThan(states[0]!.length * 2 * 8);
    let index = states.length - 1, moves = 0;
    while (history.canUndo.value) { expect(history.move(-1)).toBe(states[--index]); moves++; }
    expect(moves).toBeGreaterThan(0); expect(moves).toBeLessThan(budget.entries); expect(index).toBeGreaterThan(0);
    while (history.canRedo.value) expect(history.move(1)).toBe(states[++index]);
    expect(index).toBe(300);
    history.reset("reset");
    expect(history.retainedBytes.value).toBe(10); expect(history.current.value).toBe("reset");
    expect(history.canUndo.value).toBe(false); expect(history.canRedo.value).toBe(false); expect(history.context.value).toBeUndefined();
  });

  it("keeps rolling checkpoint boundaries correct for merged edits, amendments and new undo branches", () => {
    const prefix = "image payload ".repeat(4000), suffix = " tail".repeat(1000), value = (text: string) => `${prefix}${text}${suffix}`;
    const states = Array.from({ length: 301 }, (_, index) => value(String(index))), history = useTemplateHistory(states[0]!);
    states.slice(1).forEach(state => history.record(state));
    history.record(value("draft a"), { pageIndex: 0 }, "tool", "historyParams");
    history.record(value("draft ab"), { pageIndex: 1 }, "tool", "historyParams");
    history.amend(value("applied"), { pageIndex: 2 });
    const expected = [...states, value("applied")];
    let index = expected.length - 1, undoCount = 0;
    while (history.canUndo.value) { expect(history.move(-1)).toBe(expected[--index]); undoCount++; }
    expect(undoCount).toBe(99);
    while (history.canRedo.value) expect(history.move(1)).toBe(expected[++index]);
    expect(history.undoAction.value).toBe("historyParams"); expect(history.context.value).toEqual({ pageIndex: 2 });
    expect(history.move(-1)).toBe(states[300]);
    history.record(value("new branch"), undefined, "tool", "historyName");
    expect(history.canRedo.value).toBe(false); expect(history.move(-1)).toBe(states[300]);
    expect(history.move(1)).toBe(value("new branch")); expect(history.undoAction.value).toBe("historyName");
    expect(history.retainedBytes.value).toBeLessThan(value("").length * 2 * 8);
  });
});
