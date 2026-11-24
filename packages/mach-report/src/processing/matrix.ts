import type { MatrixHierarchyOptions, MatrixTableResult } from "./matrix-model";
import { validateMatrixHierarchy } from "./matrix-axis";
import { createHierarchicalMatrix, estimateHierarchicalMatrix } from "./matrix-hierarchy";
export type { MatrixAxisOptions, MatrixDimensionOrder, MatrixDimensionValue, MatrixHierarchyOptions, MatrixDimensionMember, MatrixColumnMember, MatrixTableMetadata, MatrixTableResult } from "./matrix-model";
import { accumulatePivotRows, type PivotDimension } from "./pivot-accumulator";
import {
  createAggregateAccumulator,
  type AggregateDefinition,
} from "./aggregate";
export interface MatrixTableOptions {
  rowFields: readonly string[];
  columnFields: readonly string[];
  measures: readonly (AggregateDefinition & { label?: string })[];
  totals?: boolean;
  rowHeader?: string;
  columnWidthMm?: number;
  rowWidthMm?: number;
  maxRows?: number;
  maxColumns?: number;
  maxInputRows?: number;
  maxCells?: number;
  /** Opt-in hierarchical dimensions, physical merged headers and prefix subtotals. */
  hierarchy?: MatrixHierarchyOptions;
  /** Hierarchical aggregate work, checked before measure reads; default 10 million updates. */
  maxAggregateUpdates?: number;
}
function dimensionValues(
  row: Record<string, unknown>,
  fields: readonly string[],
): unknown[] {
  const values = fields.map((field) =>
    Object.prototype.hasOwnProperty.call(row, field) ? row[field] : null,
  );
  if (
    values.some(
      (value) =>
        value != null &&
        typeof value !== "string" &&
        typeof value !== "boolean" &&
        !(typeof value === "number" && Number.isFinite(value)),
    )
  )
    throw new Error("矩阵维度必须是有限 JSON 标量");
  return values;
}
function dimensionKey(values: readonly unknown[]): string {
  return JSON.stringify(values.map((value) => [typeof value, value ?? null]));
}
type DimensionIndex = Map<string, PivotDimension | undefined>;
/** Keep only budgeted members, not rows. Labels are built when a member is first displayed. */
function resolveDimension(row: Record<string, unknown>, fields: readonly string[], index: DimensionIndex): PivotDimension {
  const values = dimensionValues(row, fields), key = dimensionKey(values);
  const found = index.get(key);
  if (found) return found;
  if (!index.has(key)) throw new Error("矩阵维度在预算检查后发生变化");
  const member = { key, label: values.map(value => value == null ? "" : String(value)).join(" / ") };
  index.set(key, member);
  return member;
}
function validateMatrixBounds(options: MatrixTableOptions): void {
  for (const key of [
    "maxRows",
    "maxColumns",
    "maxInputRows",
    "maxCells",
    "maxAggregateUpdates",
  ] as const)
    if (
      options[key] !== undefined &&
      (!Number.isSafeInteger(options[key]) || options[key]! < 1)
    )
      throw new Error("矩阵预算应为正安全整数");
  for (const key of ["columnWidthMm", "rowWidthMm"] as const)
    if (
      options[key] !== undefined &&
      (!Number.isFinite(options[key]) || options[key]! <= 0)
    )
      throw new Error("矩阵列宽应为正数");
}
export function validateMatrixOptions(options: MatrixTableOptions): void {
  if (
    !options ||
    !Array.isArray(options.rowFields) ||
    !Array.isArray(options.columnFields) ||
    !Array.isArray(options.measures)
  )
    throw new Error("矩阵需要行维度、列维度和度量数组");
  for (const fields of [options.rowFields, options.columnFields])
    if (
      fields.some((field) => typeof field !== "string" || !field.trim()) ||
      new Set(fields).size !== fields.length
    )
      throw new Error("矩阵维度字段应非空且唯一");
  validateMatrixBounds(options);
  if (
    !options.rowFields.length ||
    !options.columnFields.length ||
    options.rowFields.length > 16 ||
    options.columnFields.length > 16
  )
    throw new Error("矩阵需要 1–16 个行/列维度");
  if (!options.measures.length || options.measures.length > 32)
    throw new Error("矩阵需要 1–32 个度量");
  const names = options.measures.map((item) => {
    if (!item || typeof item !== "object") throw new Error("矩阵度量应为对象");
    createAggregateAccumulator({
      ...item,
      field: item.valueField ?? item.field,
    });
    if (item.label !== undefined && typeof item.label !== "string")
      throw new Error("矩阵度量标签应为字符串");
    return item.field;
  });
  if (names.some((name) => typeof name !== "string" || !name.trim()))
    throw new Error("矩阵度量字段应非空");
  if (options.hierarchy !== undefined) validateMatrixHierarchy(options.hierarchy, options.rowFields, options.columnFields);
}
export interface MatrixTableShape {
  rowCount: number;
  columnCount: number;
  cells: number;
}
/** Cardinality pass checks expansion budgets before allocating the dense pivot output. */
export function estimateMatrixTable(
  input: readonly Record<string, unknown>[],
  options: MatrixTableOptions,
): MatrixTableShape {
  validateMatrixOptions(options);
  if (options.hierarchy) return estimateHierarchicalMatrix(input, options);
  return flatMatrixIndex(input, options).shape;
}
function flatMatrixIndex(input: readonly Record<string, unknown>[], options: MatrixTableOptions): { rows: DimensionIndex; columns: DimensionIndex; shape: MatrixTableShape } {
  if (!Array.isArray(input) || input.length > (options.maxInputRows ?? 100_000))
    throw new Error("矩阵输入超出预算");
  const rows: DimensionIndex = new Map(), columns: DimensionIndex = new Map();
  for (const row of input) {
    if (!row || typeof row !== "object" || Array.isArray(row))
      throw new Error("矩阵数据行应为对象");
    rows.set(dimensionKey(dimensionValues(row, options.rowFields)), undefined);
    columns.set(dimensionKey(dimensionValues(row, options.columnFields)), undefined);
    if (
      rows.size > (options.maxRows ?? 1000) ||
      columns.size > (options.maxColumns ?? 200)
    )
      throw new Error("矩阵维度数量超出预算");
    const cells =
      (rows.size + Number(!!options.totals)) *
      ((columns.size + Number(!!options.totals)) * options.measures.length + 1);
    if (cells > (options.maxCells ?? 2_000_000))
      throw new Error("矩阵输出超出 maxCells 预算");
  }
  const rowCount = rows.size + Number(!!options.totals && input.length > 0),
    columnCount =
      (columns.size + Number(!!options.totals)) * options.measures.length + 1;
  return { rows, columns, shape: { rowCount, columnCount, cells: rowCount * columnCount } };
}
/** Multi-measure pivot shares dimensions and original rows; weighted totals never average averages. */
export function createMatrixTable(input: readonly Record<string, unknown>[], options: MatrixTableOptions): MatrixTableResult {
  validateMatrixOptions(options);
  if (options.hierarchy) return createHierarchicalMatrix(input, options);
  const dimensions = flatMatrixIndex(input, options);
  const pivot = accumulatePivotRows(input, {
    row: row => resolveDimension(row, options.rowFields, dimensions.rows), column: row => resolveDimension(row, options.columnFields, dimensions.columns),
    measures: options.measures.map(measure => ({ ...measure, field: measure.valueField ?? measure.field })),
    totals: options.totals, check: () => {}, // Only preflight-budgeted member identities reach the shared accumulator.
  });
  const rows: Record<string, unknown>[] = [...pivot.groups.values()].map(group => ({ rowLabel: group.label }));
  const columns: MatrixTableResult["columns"] = [{ field: "rowLabel", header: options.rowHeader ?? options.rowFields.join(" / "), semanticRole: "dimension" }];
  const totalRow: Record<string, unknown> = { rowLabel: "合计" };
  options.measures.forEach((measure, metric) => {
    const dimensions = [...pivot.columns.entries()].map(([key, label], index) => ({ key, label, field: `c${index}_${metric}` }));
    if (options.totals) dimensions.push({ key: "", label: "合计", field: `total_${metric}` });
    for (const column of dimensions) {
      const total = column.field === `total_${metric}`;
      columns.push({ field: column.field, header: `${column.label} · ${measure.label ?? `${measure.field} (${measure.op})`}`, semanticRole: "measure",
        ...(measure.digits === undefined ? {} : { format: { kind: "number", digits: measure.digits } }) });
      let index = 0;
      for (const group of pivot.groups.values()) {
        rows[index++]![column.field] = (total ? group.totals?.[metric] : group.cells.get(column.key)?.[metric])?.value() ?? (measure.op === "count" ? 0 : null);
      }
      totalRow[column.field] = (total ? pivot.totals?.[metric] : pivot.columnTotals.get(column.key)?.[metric])?.value() ?? (measure.op === "count" ? 0 : null);
    }
  });
  if (options.totals && input.length) rows.push(totalRow);
  return { rows, columns };
}
