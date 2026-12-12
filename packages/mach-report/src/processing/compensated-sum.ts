/** Neumaier summation retains small terms even when a larger term cancels the running total. */
export class CompensatedSum {
  private total = 0;
  private correction = 0;

  add(value: number): void {
    const next = this.total + value;
    this.correction += Math.abs(this.total) >= Math.abs(value)
      ? (this.total - next) + value
      : (value - next) + this.total;
    this.total = next;
  }

  value(): number {
    return this.total + this.correction;
  }
}

export function sumNumbers(values: readonly number[]): number {
  const sum = new CompensatedSum();
  for (const value of values) sum.add(value);
  return sum.value();
}
