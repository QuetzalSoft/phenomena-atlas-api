import { err, ok, type Result } from "neverthrow";
import type { Characteristic } from "../../phenomenon/phenomenon.public.js";
import { type CharacteristicValue, checkReportContent, type IncidentReportDraft, isCalendarDate } from "./incident-report.js";
import type { ReportErrorDetails } from "./incident-report.errors.js";
import { FileTooLargeError, InvalidCsvFileError, type RowProblem, TooManyRowsError } from "./incident-report-load.errors.js";

/** The limits of one file (ADR 0031). */
export const maxFileBytes = 5 * 1024 * 1024;
export const maxRows = 10_000;
/** How many problems an answer lists. The rest are counted as truncated. */
export const maxProblems = 100;

/** The contract's limit for a description, in code points. */
const maxDescriptionLength = 2000;
const maxRegionId = 2_147_483_647;

/** The columns every file has, besides one per active characteristic. */
const fixedColumns = new Set(["regionId", "occurredOn", "description"]);
const requiredFixedColumns = ["regionId", "occurredOn"];

/** One record of a CSV file: the line it starts on, the header being line 1, and its cells. */
export interface CsvRecord {
  line: number;
  cells: string[];
}

/** One row that is ready to be checked against the partition and stored. */
export interface LoadedRow {
  /** The line of the file it came from. */
  row: number;
  draft: IncidentReportDraft;
}

/** What a readable file holds: the rows that read well, and the problems of those that did not. */
export interface ReadFile {
  rows: LoadedRow[];
  problems: RowProblem[];
}

/**
 * Reads CSV as RFC 4180 writes it: cells separated by commas, quoted with double quotes, a quote
 * inside a quoted cell written twice, line breaks allowed inside quotes. A byte order mark at
 * the start is dropped, and lines may end in LF, CRLF or CR. Blank lines are skipped.
 */
export function parseCsv(text: string): Result<CsvRecord[], InvalidCsvFileError> {
  const source = text.startsWith("﻿") ? text.slice(1) : text;
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = "";
  let inQuotes = false;
  /** A quoted cell was just closed: only a comma or a line break may follow. */
  let afterQuote = false;
  /** Anything but a line break was read in this record, so it is not a blank line. */
  let touched = false;
  let line = 1;
  let recordLine = 1;

  const endCell = () => {
    cells.push(cell);
    cell = "";
    afterQuote = false;
  };
  const endRecord = () => {
    endCell();
    if (touched || cells.length > 1 || cells[0] !== "") {
      records.push({ line: recordLine, cells });
    }
    cells = [];
    touched = false;
  };

  for (let i = 0; i < source.length; i++) {
    const char = source.charAt(i);
    if (inQuotes) {
      if (char === '"') {
        if (source.charAt(i + 1) === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
          afterQuote = true;
        }
      } else {
        if (char === "\n") {
          line++;
        }
        cell += char;
      }
    } else if (char === '"') {
      if (cell !== "" || afterQuote) {
        return err(new InvalidCsvFileError("A quote appears in the middle of a cell. Quote the whole cell, and write a quote inside it twice.", line));
      }
      inQuotes = true;
      touched = true;
    } else if (char === ",") {
      endCell();
      touched = true;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source.charAt(i + 1) === "\n") {
        i++;
      }
      endRecord();
      line++;
      recordLine = line;
    } else {
      if (afterQuote) {
        return err(new InvalidCsvFileError("Text follows the closing quote of a cell.", line));
      }
      cell += char;
      touched = true;
    }
  }
  if (inQuotes) {
    return err(new InvalidCsvFileError("A quoted cell is never closed.", recordLine));
  }
  if (touched || cell !== "" || cells.length > 0) {
    endRecord();
  }
  return ok(records);
}

/**
 * Reads a file of incident reports against the characteristics of a phenomenon that accepts
 * them. `today` is the date in the metropolitan area, as YYYY-MM-DD.
 *
 * A file the API cannot read as the table it takes is refused whole, with the line when there
 * is one. Otherwise every row is checked with the rules of filing a report, and each wrong row
 * gives one problem, the first it has. Whether a region is part of the current partition is for
 * the caller to check, against the partition (ADR 0031).
 */
export function readIncidentReportCsv(
  text: string,
  characteristics: readonly Characteristic[],
  today: string,
): Result<ReadFile, FileTooLargeError | InvalidCsvFileError | TooManyRowsError> {
  if (Buffer.byteLength(text, "utf8") > maxFileBytes) {
    return err(new FileTooLargeError(maxFileBytes));
  }
  const parsed = parseCsv(text);
  if (parsed.isErr()) {
    return err(parsed.error);
  }
  const [header, ...data] = parsed.value;
  if (!header) {
    return err(new InvalidCsvFileError("The file is empty."));
  }

  const active = characteristics.filter((characteristic) => !characteristic.retired);
  const byKey = new Map(active.map((characteristic) => [characteristic.key, characteristic]));
  const columnIndex = new Map<string, number>();
  for (const [index, column] of header.cells.entries()) {
    if (columnIndex.has(column)) {
      return err(new InvalidCsvFileError(`The column "${column}" appears twice.`, 1));
    }
    if (!fixedColumns.has(column) && !byKey.has(column)) {
      return err(new InvalidCsvFileError(`"${column}" is not a column this phenomenon takes.`, 1));
    }
    columnIndex.set(column, index);
  }
  for (const column of [...requiredFixedColumns, ...active.filter((characteristic) => characteristic.required).map((characteristic) => characteristic.key)]) {
    if (!columnIndex.has(column)) {
      return err(new InvalidCsvFileError(`The column "${column}" is missing.`, 1));
    }
  }
  if (data.length === 0) {
    return err(new InvalidCsvFileError("The file has no reports."));
  }
  if (data.length > maxRows) {
    return err(new TooManyRowsError(maxRows));
  }
  for (const record of data) {
    if (record.cells.length !== header.cells.length) {
      return err(new InvalidCsvFileError(`Line ${record.line} has ${record.cells.length} cells and the header has ${header.cells.length}.`, record.line));
    }
  }

  const rows: LoadedRow[] = [];
  const problems: RowProblem[] = [];
  for (const record of data) {
    const read = readRow(record, columnIndex, active, characteristics, today);
    if (read.isErr()) {
      problems.push(read.error);
    } else {
      rows.push({ row: record.line, draft: read.value });
    }
  }
  return ok({ rows, problems });
}

function readRow(
  record: CsvRecord,
  columnIndex: ReadonlyMap<string, number>,
  active: readonly Characteristic[],
  characteristics: readonly Characteristic[],
  today: string,
): Result<IncidentReportDraft, RowProblem> {
  const row = record.line;
  const cell = (column: string): string => {
    const index = columnIndex.get(column);
    return index === undefined ? "" : (record.cells[index] ?? "");
  };
  const fail = (column: string, code: string, message: string): Result<IncidentReportDraft, RowProblem> => err({ row, column, code, message });

  const regionText = cell("regionId");
  const regionId = /^[0-9]+$/.test(regionText) ? Number(regionText) : 0;
  if (regionId < 1 || regionId > maxRegionId) {
    return fail("regionId", "invalid_region_id", "The region is the whole number that identifies it in the list of regions.");
  }

  const occurredOn = cell("occurredOn");
  if (!isCalendarDate(occurredOn)) {
    return fail("occurredOn", "invalid_occurred_on", "The date is written YYYY-MM-DD.");
  }

  const descriptionText = cell("description");
  if ([...descriptionText].length > maxDescriptionLength) {
    return fail("description", "invalid_request", `The description is longer than ${maxDescriptionLength} characters.`);
  }

  const values: Record<string, CharacteristicValue> = {};
  for (const characteristic of active) {
    const text = cell(characteristic.key);
    if (text === "") {
      continue;
    }
    const value = readValue(characteristic, text);
    if (value === undefined) {
      return fail(characteristic.key, "invalid_characteristic_value", `The value of "${characteristic.key}" is not ${describeType(characteristic)}.`);
    }
    values[characteristic.key] = value;
  }

  const draft: IncidentReportDraft = { regionId, occurredOn, description: descriptionText === "" ? undefined : descriptionText, values };
  const checked = checkReportContent(draft, characteristics, today);
  if (checked.isErr()) {
    const { code, message, details } = checked.error;
    return fail(columnOf(details), code, message);
  }
  return ok(draft);
}

/** A cell as the value of a characteristic, or nothing when it is not written the way its type takes. */
function readValue(characteristic: Characteristic, text: string): CharacteristicValue | undefined {
  switch (characteristic.type) {
    case "number": {
      // A dot for the decimals, and no thousands separator, so that a file reads the same for everyone.
      const number = /^-?[0-9]+(\.[0-9]+)?$/.test(text) ? Number(text) : Number.NaN;
      return Number.isFinite(number) ? number : undefined;
    }
    case "boolean": {
      // Spreadsheets write TRUE and FALSE.
      const lower = text.toLowerCase();
      if (lower === "true") {
        return true;
      }
      return lower === "false" ? false : undefined;
    }
    case "choice":
    case "text":
    case "date":
      return text;
  }
}

function describeType(characteristic: Characteristic): string {
  switch (characteristic.type) {
    case "number":
      return characteristic.integer ? "a whole number, written with digits only" : "a number, with a dot for the decimals";
    case "boolean":
      return "true or false";
    case "choice":
      return "the key of one of its options";
    case "text":
      return "a text";
    case "date":
      return "a date written YYYY-MM-DD";
  }
}

/** The column of the file a rule of a report is about. */
function columnOf(details: ReportErrorDetails): string {
  if (details.key !== undefined) {
    return details.key;
  }
  return details.path === "/occurredOn" ? "occurredOn" : "regionId";
}
