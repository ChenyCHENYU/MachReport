import type { ComponentStyle, GridCell } from "../schema/render-plan";
import type { ListColumn, ListComponent } from "./list-model";
import { DEFAULT_FONT_PT } from "../defaults";
import { evalStyleRule, formatValue, toExcelNumberFormat, type ColumnFormat } from "../format";
import { mergeComponentStyles } from "../render/style";
import type { TreeRow } from "../processing/tree";
import { automaticCellAlignment } from "../render/cell-style";
export function listTreeIndent(list: ListComponent, column: ListColumn, row: TreeRow, paddingMm = list.paddingMm ?? 1): number {
  if (column.field !== list.tree!.labelField) return 0;
  return Math.min(row.depth * (list.tree!.indentMm ?? 3), Math.max(0, column.widthMm - paddingMm * 2 - 4));
}
export function applyListTreeMetadata(cell: GridCell, column: ListColumn, row: TreeRow, list: ListComponent): void {
  const tree = list.tree!;
  if (tree.input === "nested" || [tree.idField, tree.parentField].includes(column.field)) cell.editable = false;
  if (row.hasChildren && tree.parentValues === "leaf-aggregate" && tree.aggregates?.some(item => item.field === column.field)) { cell.derived = true; cell.editable = false; }
}
/** Shared semantic alignment for the paginator and bounded designer samples. */
export function resolveListAutoAlignment(value: unknown, format?: ColumnFormat, role?: ListColumn["semanticRole"], valueType?: GridCell["valueType"]): "left" | "center" | "right" {
  if (role === "identifier" || role === "dimension" || role === "date") return "center";
  if (role === "measure") return "center";
  if (role === "text") return "left";
  return automaticCellAlignment(value, format?.kind === "number" || format?.kind === "percent" || format?.kind === "date" || valueType === "number" || valueType === "boolean");
}
export function listCellText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "是" : "否";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  try { return JSON.stringify(value); } catch { return String(value); }
}
export function isListReceiptField(list: ListComponent, field: string): boolean {
  return field === list.revisionField || field === list.sourceTokenField;
}
export function resolveListHeaderStyle(list: ListComponent, column: ListColumn): ComponentStyle {
  let style = mergeComponentStyles({ fontSize: list.fontSizePt ?? DEFAULT_FONT_PT, bold: list.headerBold ?? true, align: "center", verticalAlign: "middle", backgroundColor: list.headerBackgroundColor }, column.style);
  if (list.headerAlign !== undefined) style.align = list.headerAlign;
  style = mergeComponentStyles(style, list.headerStyle);
  if (column.headerAlign !== undefined) style.align = column.headerAlign;
  return mergeComponentStyles(style, column.headerStyle);
}
/** Resolves only one sample cell; it performs no grouping, pagination or full-dataset traversal. */
function sampleValueMetadata(cell: GridCell, column: ListColumn, value: unknown): void {
  if (value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) cell.value = value;
  const numeric = column.format?.kind === "number" || column.format?.kind === "percent";
  if (column.valueType !== undefined) cell.valueType = column.valueType;
  else if (numeric) cell.valueType = "number";
  if (column.editable !== undefined) cell.editable = column.editable;
  const numberFormat = toExcelNumberFormat(column.format);
  if ((typeof cell.value === "number" || cell.value == null) && numberFormat !== undefined) cell.numberFormat = numberFormat;
}
export function resolveListSampleCell(list: ListComponent, column: ListColumn, row: Record<string, unknown>): GridCell {
  const hidden = !!column.visibleWhen && !evalStyleRule(row, column.visibleWhen);
  const value = hidden ? null : row[column.field];
  const alignment = column.align ?? column.style?.align ?? list.align ?? "auto";
  let style = mergeComponentStyles({ fontSize: list.fontSizePt ?? DEFAULT_FONT_PT, verticalAlign: "middle" }, column.style);
  style.align = alignment === "auto" ? resolveListAutoAlignment(value, column.format, column.semanticRole, column.valueType) : alignment;
  const rule = column.rules?.find((item) => evalStyleRule(row, item.when));
  if (rule) style = mergeComponentStyles(style, rule.style);
  const cell: GridCell = { text: column.format ? formatValue(value, column.format) : listCellText(value), style };
  sampleValueMetadata(cell, column, value);
  if (list.computed?.some((item) => item.field === column.field)) { cell.derived = true; cell.editable = false; }
  if (hidden || isListReceiptField(list, column.field)) cell.editable = false;
  return cell;
}
export function resolveTreeListSampleCell(list: ListComponent, column: ListColumn, entry: TreeRow): GridCell {
  const cell = resolveListSampleCell(list, column, entry.row), indentMm = listTreeIndent(list, column, entry);
  if (column.field === list.tree!.labelField) cell.style = { ...cell.style, align: "left" };
  if (indentMm) cell.indentMm = indentMm;
  applyListTreeMetadata(cell, column, entry, list);
  return cell;
}
