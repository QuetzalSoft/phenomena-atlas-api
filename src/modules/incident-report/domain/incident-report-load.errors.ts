/** One wrong value of a loaded file: where it is, and why it is refused. */
export interface RowProblem {
  /** The line of the file, the header being line 1. */
  row: number;
  /** The column of the file: `regionId`, `occurredOn`, `description` or a characteristic's key. */
  column: string;
  /** A code of filing one report, or `invalid_region_id` or `invalid_occurred_on`. */
  code: string;
  message: string;
}

/** A bulk load of incident reports the API refuses, with a stable code (ADR 0031). */
export abstract class IncidentReportLoadRefusedError extends Error {
  abstract readonly code: string;
}

/** The file is not a table of the shape a load takes. */
export class InvalidCsvFileError extends IncidentReportLoadRefusedError {
  readonly code = "invalid_csv_file";

  constructor(
    message: string,
    /** The line it is about, when it is about one. */
    readonly row?: number,
  ) {
    super(message);
  }
}

export class FileTooLargeError extends IncidentReportLoadRefusedError {
  readonly code = "file_too_large";

  constructor(readonly maxBytes: number) {
    super(`The file is larger than ${maxBytes} bytes.`);
  }
}

export class TooManyRowsError extends IncidentReportLoadRefusedError {
  readonly code = "too_many_rows";

  constructor(readonly maxRows: number) {
    super(`The file has more than ${maxRows} reports.`);
  }
}

/** Some rows break the rules of a report. Nothing was loaded. */
export class InvalidIncidentReportLoadError extends IncidentReportLoadRefusedError {
  readonly code = "invalid_incident_report_load";

  constructor(
    readonly problems: readonly RowProblem[],
    /** True when there were more problems than the list holds. */
    readonly truncated: boolean,
  ) {
    super("Some rows of the file break the rules of an incident report.");
  }
}

/** A file with these exact bytes was already loaded into the phenomenon. */
export class IncidentReportLoadDuplicateError extends IncidentReportLoadRefusedError {
  readonly code = "incident_report_load_duplicate";

  constructor() {
    super("A file with the same content was already loaded into this phenomenon.");
  }
}
