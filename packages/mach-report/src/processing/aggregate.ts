import {
  addDecimal,
  compareDecimal,
  divideDecimal,
  multiplyDecimal,
  parseDecimal,
  printDecimal,
  decimalDigits,
  type DecimalValue,
} from "./decimal";
import { CompensatedSum } from "./compensated-sum";
export type AggregateOperation =
  | "sum"
  | "count"
  | "avg"
  | "min"
  | "max"
  | "weightedAvg";
export interface AggregateDefinition {
  /** Output column; valueField defaults to this field. */
  field: string;
  op: AggregateOperation;
  valueField?: string;
  weightField?: string;
  numeric?: "number" | "decimal";
  digits?: number;
}
export interface AggregateRequest {
  op: AggregateOperation;
  field?: string;
  weightField?: string;
  numeric?: "number" | "decimal";
  digits?: number;
}
export interface AggregateAccumulator {
  add(row: Readonly<Record<string, unknown>>): void;
  value(): number | string | null;
}
const OPERATIONS: readonly AggregateOperation[] = [
  "sum",
  "count",
  "avg",
  "min",
  "max",
  "weightedAvg",
];
const DECIMAL_ZERO: DecimalValue = { coefficient: 0n, scale: 0 };
function finite(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(
      "聚合度量必须是有限数字，不能隐式转换；小数文本请显式选择 decimal",
    );
  return value;
}
function own(row: Readonly<Record<string, unknown>>, field?: string): unknown {
  return field && Object.prototype.hasOwnProperty.call(row, field)
    ? row[field]
    : undefined;
}
function countAccumulator(field?: string): AggregateAccumulator {
  let count = 0;
  return {
    add(row) {
      if (!field || own(row, field) != null) count++;
    },
    value: () => count,
  };
}
function numericAccumulator({ op, field, weightField }: AggregateRequest): AggregateAccumulator {
  const sum = new CompensatedSum();
  const weights = op === "weightedAvg" ? new CompensatedSum() : undefined;
  let count = 0;
  let extremum = op === "min" ? Infinity : -Infinity;
  return {
    add(row) {
      const raw = own(row, field);
      if (raw == null) return;
      const value = finite(raw);
      if (weights) {
        const weight = own(row, weightField);
        if (weight == null) return;
        const factor = finite(weight);
        if (factor < 0) throw new Error("加权平均的权重不能为负数");
        sum.add(value * factor);
        weights.add(factor);
      } else if (op === "min") extremum = Math.min(extremum, value);
      else if (op === "max") extremum = Math.max(extremum, value);
      else sum.add(value);
      count++;
    },
    value() {
      if (!count) return null;
      if (op === "min" || op === "max") return extremum;
      const divisor = weights?.value() ?? (op === "avg" ? count : 1);
      if (divisor === 0) return null;
      const result = sum.value() / divisor;
      if (!Number.isFinite(divisor) || !Number.isFinite(result)) throw new Error("聚合计算溢出");
      return result;
    },
  };
}
function decimalAccumulator({ op, field, weightField, digits }: AggregateRequest): AggregateAccumulator {
  let count = 0;
  let sum = DECIMAL_ZERO;
  let weightSum = DECIMAL_ZERO;
  let extremum: DecimalValue | undefined;
  return {
    add(row) {
      const raw = own(row, field);
      if (raw == null) return;
      if (op === "weightedAvg") {
        const weight = own(row, weightField);
        if (weight == null) return;
        const value = parseDecimal(raw);
        const factor = parseDecimal(weight);
        if (factor.coefficient < 0n) throw new Error("加权平均的权重不能为负数");
        sum = addDecimal(sum, multiplyDecimal(value, factor));
        weightSum = addDecimal(weightSum, factor);
      } else if (op === "min" || op === "max") {
        const value = parseDecimal(raw);
        const order = extremum ? compareDecimal(value, extremum) : 0;
        if (!extremum || (op === "min" ? order < 0 : order > 0)) extremum = value;
      } else sum = addDecimal(sum, parseDecimal(raw));
      count++;
    },
    value() {
      if (!count) return null;
      if (op === "weightedAvg" && weightSum.coefficient === 0n) return null;
      let result = extremum ?? sum;
      if (op === "avg") result = divideDecimal(sum, parseDecimal(count), digits);
      if (op === "weightedAvg") result = divideDecimal(sum, weightSum, digits);
      return printDecimal(result, digits);
    },
  };
}
/** Nulls are skipped; count with no field counts rows, all-null numeric aggregates stay null. */
export function createAggregateAccumulator(
  request: AggregateRequest,
): AggregateAccumulator {
  if (request.digits !== undefined) decimalDigits(request.digits);
  if (
    request.numeric !== undefined &&
    request.numeric !== "number" &&
    request.numeric !== "decimal"
  )
    throw new Error("未知聚合数值模式");
  if (!OPERATIONS.includes(request.op)) throw new Error("未知聚合操作");
  if (request.op !== "count" && !request.field)
    throw new Error("聚合需要度量字段");
  if (request.op === "weightedAvg" && !request.weightField)
    throw new Error("加权平均需要权重字段");
  if (request.op === "count") return countAccumulator(request.field);
  return request.numeric === "decimal"
    ? decimalAccumulator(request)
    : numericAccumulator(request);
}
export function aggregateRows(
  rows: readonly Record<string, unknown>[],
  request: AggregateRequest,
): number | string | null {
  const accumulator = createAggregateAccumulator(request);
  for (const row of rows) accumulator.add(row);
  return accumulator.value();
}
