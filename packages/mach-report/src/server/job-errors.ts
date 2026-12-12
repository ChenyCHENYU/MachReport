// The service and its storage adapter may load different Node module formats.
const jobErrorBrand = Symbol.for("@agile-team/mach-report/ReportJobError");

export class ReportJobError extends Error {
  constructor(readonly code: "input" | "conflict" | "missing" | "lease" | "closed" | "capacity", message: string) { super(message); this.name = "ReportJobError"; }
}
Object.defineProperty(ReportJobError.prototype, jobErrorBrand, { value: true });

export function isJobStorageCapacityError(error: unknown): boolean {
  return error instanceof Error && jobErrorBrand in error && error[jobErrorBrand] === true
    && "code" in error && error.code === "capacity";
}

/** Requests keep the public input error. A handler result has a separate budget diagnostic. */
export class JobJsonLimitError extends ReportJobError {
  constructor(message: string) { super("input", message); }
}
