import { describe, expect, it } from "vitest";
import type { Characteristic } from "../../phenomenon/phenomenon.public.js";
import { maxFileBytes, maxRows, parseCsv, readIncidentReportCsv } from "./incident-report-csv.js";

const victims: Characteristic = { type: "number", key: "victims", label: "Victims", required: true, retired: false, integer: true, minimum: 0, maximum: 50 };
const depth: Characteristic = { type: "number", key: "depth", label: "Depth", required: false, retired: false, integer: false };
const weapon: Characteristic = { type: "boolean", key: "weapon", label: "Weapon", required: false, retired: false };
const severity: Characteristic = {
  type: "choice",
  key: "severity",
  label: "Severity",
  required: true,
  retired: false,
  options: [
    { key: "low", label: "Low", weight: 1, retired: false },
    { key: "medium", label: "Medium", weight: 2, retired: true },
    { key: "high", label: "High", weight: 3, retired: false },
  ],
};
const place: Characteristic = { type: "text", key: "place", label: "Place", required: false, retired: false, maxLength: 5 };
const noticed: Characteristic = { type: "date", key: "noticed", label: "Noticed on", required: false, retired: false };
const old: Characteristic = { type: "boolean", key: "old", label: "Old question", required: true, retired: true };

const characteristics = [victims, depth, weapon, severity, place, noticed, old];
const today = "2026-12-04";
const header = "regionId,occurredOn,description,victims,severity";

const read = (...lines: string[]) => readIncidentReportCsv(lines.join("\n"), characteristics, today);
const summary = (problems: readonly { row: number; column: string; code: string }[]) => problems.map(({ row, column, code }) => ({ row, column, code }));

describe("parseCsv", () => {
  it("reads records and the line each starts on", () => {
    expect(parseCsv("a,b\n1,2\n")._unsafeUnwrap()).toEqual([
      { line: 1, cells: ["a", "b"] },
      { line: 2, cells: ["1", "2"] },
    ]);
  });

  it("accepts CRLF and CR line ends, and a last line with no line end", () => {
    expect(parseCsv("a,b\r\n1,2")._unsafeUnwrap()).toEqual([
      { line: 1, cells: ["a", "b"] },
      { line: 2, cells: ["1", "2"] },
    ]);
    expect(parseCsv("a\r1")._unsafeUnwrap()).toEqual([
      { line: 1, cells: ["a"] },
      { line: 2, cells: ["1"] },
    ]);
  });

  it("drops the byte order mark that spreadsheets write", () => {
    expect(parseCsv("﻿a,b")._unsafeUnwrap()).toEqual([{ line: 1, cells: ["a", "b"] }]);
  });

  it("reads quoted cells with commas and doubled quotes", () => {
    expect(parseCsv('a,"b,c","d ""q"""')._unsafeUnwrap()).toEqual([{ line: 1, cells: ["a", "b,c", 'd "q"'] }]);
  });

  it("allows a line break inside quotes and keeps counting lines", () => {
    expect(parseCsv('"a\nb",c\nx,y')._unsafeUnwrap()).toEqual([
      { line: 1, cells: ["a\nb", "c"] },
      { line: 3, cells: ["x", "y"] },
    ]);
  });

  it("skips blank lines but keeps their place in the count", () => {
    expect(parseCsv("a\n\nb")._unsafeUnwrap()).toEqual([
      { line: 1, cells: ["a"] },
      { line: 3, cells: ["b"] },
    ]);
  });

  it("tells an empty quoted cell from a blank line", () => {
    expect(parseCsv('a,""\n""')._unsafeUnwrap()).toEqual([
      { line: 1, cells: ["a", ""] },
      { line: 2, cells: [""] },
    ]);
  });

  it("refuses a quoted cell that is never closed", () => {
    expect(parseCsv('a,"b')._unsafeUnwrapErr()).toMatchObject({ code: "invalid_csv_file", row: 1 });
  });

  it("refuses a quote in the middle of a cell", () => {
    expect(parseCsv('a,b"c')._unsafeUnwrapErr()).toMatchObject({ code: "invalid_csv_file", row: 1 });
  });

  it("refuses text after the closing quote of a cell", () => {
    expect(parseCsv('"a"b')._unsafeUnwrapErr()).toMatchObject({ code: "invalid_csv_file", row: 1 });
  });
});

describe("readIncidentReportCsv", () => {
  it("reads a file into reports, with the line of each", () => {
    const { rows, problems } = read(header, '7,2026-12-01,"Near the park, at night",2,high', "8,2026-12-02,,0,low")._unsafeUnwrap();

    expect(problems).toEqual([]);
    expect(rows).toEqual([
      { row: 2, draft: { regionId: 7, occurredOn: "2026-12-01", description: "Near the park, at night", values: { victims: 2, severity: "high" } } },
      { row: 3, draft: { regionId: 8, occurredOn: "2026-12-02", description: undefined, values: { victims: 0, severity: "low" } } },
    ]);
  });

  it("takes the columns in any order, and leaves out the optional ones", () => {
    const { rows } = read("severity,victims,occurredOn,regionId", "low,3,2026-12-01,9")._unsafeUnwrap();

    expect(rows).toEqual([{ row: 2, draft: { regionId: 9, occurredOn: "2026-12-01", description: undefined, values: { victims: 3, severity: "low" } } }]);
  });

  it("reads every type of value, and leaves out the empty cells", () => {
    const columns = "regionId,occurredOn,victims,depth,weapon,severity,place,noticed";

    const full = read(columns, "1,2026-12-01,2,1.5,TRUE,high,Park,2026-02-28")._unsafeUnwrap();
    expect(full.rows[0]?.draft.values).toEqual({ victims: 2, depth: 1.5, weapon: true, severity: "high", place: "Park", noticed: "2026-02-28" });

    const sparse = read(columns, "1,2026-12-01,2,,,high,,")._unsafeUnwrap();
    expect(sparse.rows[0]?.draft.values).toEqual({ victims: 2, severity: "high" });
  });

  it("ignores a blank line at the end", () => {
    expect(read(header, "1,2026-12-01,,2,high", "")._unsafeUnwrap().rows).toHaveLength(1);
  });

  describe("a file it cannot read as the table it takes", () => {
    it.each<[string, string[], number]>([
      ["a file with nothing in it", [""], 0],
      ["no reports", [header], 0],
      ["a missing required column", ["regionId,occurredOn,victims", "1,2026-12-01,2"], 1],
      ["a missing regionId", ["occurredOn,victims,severity", "2026-12-01,2,high"], 1],
      ["a column the phenomenon does not take", [`${header},color`, "1,2026-12-01,,2,high,red"], 1],
      ["the column of a retired characteristic", [`${header},old`, "1,2026-12-01,,2,high,true"], 1],
      ["a column twice", [`${header},victims`, "1,2026-12-01,,2,high,2"], 1],
      ["a row with the wrong number of cells", [header, "1,2026-12-01,,2,high", "2,2026-12-01,,2"], 3],
    ])("refuses %s", (_name, lines, row) => {
      const error = read(...lines)._unsafeUnwrapErr();

      expect(error.code).toBe("invalid_csv_file");
      if (row > 0) {
        expect(error).toMatchObject({ row });
      }
    });

    it("refuses more rows than a load takes, and takes exactly that many", () => {
      const line = "1,2026-12-01,,2,high";

      expect(read(header, ...Array<string>(maxRows + 1).fill(line))._unsafeUnwrapErr().code).toBe("too_many_rows");
      expect(read(header, ...Array<string>(maxRows).fill(line))._unsafeUnwrap().rows).toHaveLength(maxRows);
    });

    it("refuses a file that is too large", () => {
      expect(readIncidentReportCsv("a".repeat(maxFileBytes + 1), characteristics, today)._unsafeUnwrapErr().code).toBe("file_too_large");
    });
  });

  describe("a row that breaks the rules of a report", () => {
    it("gives each wrong row its first problem, with the line and the column", () => {
      const { rows, problems } = read(
        header,
        "abc,2026-12-01,,2,high",
        "0,2026-12-01,,2,high",
        "1,03/12/2026,,2,high",
        "1,2026-12-05,,2,high",
        "1,2026-12-01,,0.5,high",
        '1,2026-12-01,,"0,5",high',
        "1,2026-12-01,,99,high",
        "1,2026-12-01,,2,medium",
        "1,2026-12-01,,2,extreme",
        "1,2026-12-01,,2,",
        "1,2026-12-01,,,high",
        "1,2026-12-01,,2,high",
      )._unsafeUnwrap();

      expect(summary(problems)).toEqual([
        { row: 2, column: "regionId", code: "invalid_region_id" },
        { row: 3, column: "regionId", code: "invalid_region_id" },
        { row: 4, column: "occurredOn", code: "invalid_occurred_on" },
        { row: 5, column: "occurredOn", code: "occurred_in_future" },
        { row: 6, column: "victims", code: "invalid_characteristic_value" },
        { row: 7, column: "victims", code: "invalid_characteristic_value" },
        { row: 8, column: "victims", code: "number_out_of_range" },
        { row: 9, column: "severity", code: "choice_option_retired" },
        { row: 10, column: "severity", code: "unknown_choice_option" },
        { row: 11, column: "severity", code: "missing_characteristic_value" },
        { row: 12, column: "victims", code: "missing_characteristic_value" },
      ]);
      expect(rows.map(({ row }) => row)).toEqual([13]);
    });

    it("reports one problem for a row that has several", () => {
      const { problems } = read(header, "abc,not-a-date,,99,nope")._unsafeUnwrap();

      expect(summary(problems)).toEqual([{ row: 2, column: "regionId", code: "invalid_region_id" }]);
    });

    it("refuses a text that is too long and a yes/no that is neither", () => {
      const { problems } = read("regionId,occurredOn,victims,severity,place,weapon", "1,2026-12-01,2,high,Parkway,", "1,2026-12-01,2,high,Park,maybe")._unsafeUnwrap();

      expect(summary(problems)).toEqual([
        { row: 2, column: "place", code: "text_too_long" },
        { row: 3, column: "weapon", code: "invalid_characteristic_value" },
      ]);
    });

    it("limits the description to what the contract allows", () => {
      const long = (length: number) => `1,2026-12-01,${"x".repeat(length)},2,high`;

      expect(read(header, long(2000))._unsafeUnwrap().problems).toEqual([]);
      expect(summary(read(header, long(2001))._unsafeUnwrap().problems)).toEqual([{ row: 2, column: "description", code: "invalid_request" }]);
    });
  });
});
