export class ReportDocumentError extends Error {
  constructor(readonly code: "input" | "capacity" | "conflict" | "missing" | "closed", message: string) {
    super(message);
    this.name = "ReportDocumentError";
  }
}
