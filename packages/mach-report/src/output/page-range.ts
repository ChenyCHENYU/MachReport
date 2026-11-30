export interface OutputPageRange { start: number; end: number }

/** Inclusive indexes into the original plan. A range with end < start is empty. */
export function outputPageRange(pageCount: number, options: { start?: number; end?: number }): OutputPageRange {
  const start = options.start ?? 0, end = options.end ?? pageCount - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) throw new RangeError("Output page indexes must be safe integers.");
  return { start: Math.max(0, start), end: Math.min(pageCount - 1, end) };
}
