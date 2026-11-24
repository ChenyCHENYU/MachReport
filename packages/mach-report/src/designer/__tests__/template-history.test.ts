// @vitest-environment node
import { describe, expect, it } from "vitest";
import { useTemplateHistory } from "../useTemplateHistory";

describe("bounded designer history", () => {
  it("keeps action identity with merged text, amended tool cleanup, redo, branches and pruning", () => {
    const history = useTemplateHistory("initial", { entries: 3, bytes: 10_000 });
    history.record("A", undefined, "name", "historyName");
    history.record("AB", undefined, "name", "historyName");
    expect(history.undoAction.value).toBe("historyName");
    history.amend("ABC");
    expect(history.undoAction.value).toBe("historyName");
    history.move(-1);
    expect(history.undoAction.value).toBeUndefined(); expect(history.redoAction.value).toBe("historyName");
    expect(history.move(1)).toBe("ABC");
    history.record("width", undefined, undefined, "historyColumnWidth");
    history.record("geometry", undefined, undefined, "historyGeometry");
    expect(history.move(-1)).toBe("width"); expect(history.redoAction.value).toBe("historyGeometry");
    expect(history.undoAction.value).toBe("historyColumnWidth");
    history.record("new branch", undefined, undefined, "historyInsert");
    expect(history.redoAction.value).toBeUndefined(); expect(history.undoAction.value).toBe("historyInsert");
    history.move(-1); history.move(-1);
    expect(history.canUndo.value).toBe(false); expect(history.undoAction.value).toBeUndefined();
    history.reset("reset"); expect(history.redoAction.value).toBeUndefined();
  });
  it("does not merge distinct operations sharing a text group and charges action metadata to the byte budget", () => {
    const plain = useTemplateHistory("initial");
    plain.record("name");
    const bounded = useTemplateHistory("initial", { entries: 100, bytes: plain.retainedBytes.value });
    bounded.record("name", undefined, undefined, "historyName");
    expect(bounded.canUndo.value).toBe(false);
    expect(bounded.retainedBytes.value).toBeLessThanOrEqual(plain.retainedBytes.value);
    const history = useTemplateHistory("initial");
    history.record("name", undefined, "shared", "historyName");
    const before = history.retainedBytes.value;
    history.record("description", undefined, "shared", "historyDescription");
    expect(history.move(-1)).toBe("name"); expect(history.undoAction.value).toBe("historyName");
    expect(history.retainedBytes.value).toBeGreaterThan(before);
  });
  it("restores the edited list, field and section while keeping older page-only frames compatible", () => {
    const history = useTemplateHistory("initial");
    history.record("edited", { pageIndex: 1, componentIndex: 2, listIndex: 3, fieldIndex: 4, section: "fields" });
    history.annotate({ pageIndex: 1, componentIndex: 2, listIndex: 3, fieldIndex: 5, section: "fields" });
    expect(history.move(-1)).toBe("initial");
    expect(history.context.value).toEqual({ pageIndex: 1, componentIndex: 2, listIndex: 3, fieldIndex: 4, section: "fields" });
    expect(history.move(1)).toBe("edited");
    expect(history.context.value).toEqual({ pageIndex: 1, componentIndex: 2, listIndex: 3, fieldIndex: 5, section: "fields" });
    history.record("old frame", { pageIndex: 0 });
    history.move(-1);
    expect(history.context.value).toEqual({ pageIndex: 0 });
  });
  it("groups only consecutive compatible text edits and closes the group at navigation boundaries", () => {
    const history = useTemplateHistory("initial");
    history.record("a", undefined, "title");
    history.record("ab", undefined, "title");
    history.record("abc", undefined, "title");
    expect(history.move(-1)).toBe("initial");
    expect(history.move(1)).toBe("abc");
    history.record("abcd", undefined, "title");
    expect(history.move(-1)).toBe("abc");
    history.record("separate", undefined, "different");
    history.endGroup();
    history.record("next", undefined, "different");
    expect(history.move(-1)).toBe("separate");
  });
  it("prunes oldest frames by memory as well as count, and discards redo on a new branch", () => {
    const history = useTemplateHistory("one", { entries: 3, bytes: 20 });
    history.record("two"); history.record("three");
    expect(history.move(-1)).toBe("two"); expect(history.move(-1)).toBeUndefined();
    history.record("new"); expect(history.canRedo.value).toBe(false);
    history.record("a frame larger than the entire budget");
    expect(history.canUndo.value).toBe(false); expect(history.current.value).toContain("larger");
    history.reset("saved"); expect(history.canUndo.value).toBe(false); expect(history.canRedo.value).toBe(false);
  });
  it("keeps a large document with small edits as bounded deltas and restores branches exactly", () => {
    const prefix = "a".repeat(500_000), suffix = "尾部😀".repeat(1000);
    const values = Array.from({ length: 50 }, (_, index) => `${prefix}${index}${suffix}`);
    const history = useTemplateHistory(values[0]!);
    values.slice(1).forEach((item) => history.record(item));
    expect(history.retainedBytes.value).toBeLessThan(4_000_000);
    for (let index = values.length - 2; index >= 0; index--) expect(history.move(-1)).toBe(values[index]);
    for (let index = 1; index < values.length; index++) expect(history.move(1)).toBe(values[index]);
    history.move(-1); history.record(`${prefix}invalid JSON {${suffix}`);
    expect(history.canRedo.value).toBe(false);
    expect(history.move(-1)).toBe(values.at(-2));
  });

  it("promotes the retained baseline when pruning deltas and validates budgets", () => {
    const history = useTemplateHistory("a".repeat(1000), { entries: 3, bytes: 10_000 });
    for (let index = 0; index < 12; index++) history.record("a".repeat(999) + index);
    expect(history.move(-1)).toBe("a".repeat(999) + 10);
    expect(history.move(-1)).toBe("a".repeat(999) + 9);
    expect(history.move(-1)).toBeUndefined();
    expect(() => useTemplateHistory("", { entries: 0, bytes: 1 })).toThrow(RangeError);
  });
  it("retains independent before/after navigation per operation without making navigation an edit", () => {
    const history = useTemplateHistory("initial", { entries: 3, bytes: 1000 });
    history.record("front", { pageIndex: 0, componentIndex: 0 });
    history.annotate({ pageIndex: 1 });
    history.record("back", { pageIndex: 2, componentIndex: 1 });
    history.annotate({ pageIndex: 2, componentIndex: 2 });
    expect(history.record("back", { pageIndex: 0 })).toBe(false);
    expect(history.move(-1)).toBe("front"); expect(history.context.value).toEqual({ pageIndex: 2, componentIndex: 1 });
    expect(history.move(-1)).toBe("initial"); expect(history.context.value).toEqual({ pageIndex: 0, componentIndex: 0 });
    expect(history.move(1)).toBe("front"); expect(history.context.value).toEqual({ pageIndex: 1 });
    expect(history.move(1)).toBe("back"); expect(history.context.value).toEqual({ pageIndex: 2, componentIndex: 2 });
    history.record("next", { pageIndex: 2 });
    expect(history.retainedBytes.value).toBeLessThan(1000);
    expect(history.move(-1)).toBe("back"); expect(history.move(-1)).toBe("front");
    expect(history.move(-1)).toBeUndefined();
  });
});
