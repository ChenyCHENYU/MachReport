import type { ReportCellAddress } from "@agile-team/mach-report";

/** Logical render-plan coordinates; all indices are zero based. Non-grid text has no row/column. */
export interface ReportLocateAddress {
  readonly pageIndex: number;
  readonly componentIndex: number;
  readonly rowIndex?: number;
  readonly columnIndex?: number;
}

export interface ReportSearchAddress extends ReportLocateAddress {
  /** Match ordinal within this cell/component, including rich-text segments. */
  readonly occurrence: number;
}

/** Detached read-only snapshot. A pending lookup or an empty query has no current address. */
export interface ReportSearchSnapshot {
  readonly query: string;
  readonly searching: boolean;
  readonly matchIndex: number;
  readonly matchCount: number;
  readonly current: ReportSearchAddress | null;
}

/** Emitted after the requested target exists in the preview and has been revealed. */
export type ReportLocateEvent = {
  readonly source: "search";
  readonly address: ReportSearchAddress;
  readonly search: ReportSearchSnapshot;
} | {
  readonly source: "cell" | "field";
  readonly address: Readonly<ReportCellAddress>;
};

export function emptyReportSearchSnapshot(): ReportSearchSnapshot {
  return Object.freeze({ query: "", searching: false, matchIndex: 0, matchCount: 0, current: null });
}
