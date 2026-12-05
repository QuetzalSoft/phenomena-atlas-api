import { Command } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { PhenomenonNotFoundError } from "../../../phenomenon/phenomenon.public.js";
import type { IncidentReportLoadRefusedError } from "../../domain/incident-report-load.errors.js";
import type { PhenomenonNotAcceptingReportsError } from "../../domain/incident-report.errors.js";

export type LoadIncidentReportsError = IncidentReportLoadRefusedError | PhenomenonNotFoundError | PhenomenonNotAcceptingReportsError;

/** What a stored load tells the caller. */
export interface IncidentReportLoadSummary {
  id: number;
  phenomenonId: number;
  reportCount: number;
  createdAt: Date;
}

/** Loads the reports of a CSV file into a published phenomenon, all or nothing (ADR 0031). */
export class LoadIncidentReportsCommand extends Command<Result<IncidentReportLoadSummary, LoadIncidentReportsError>> {
  constructor(
    readonly phenomenonId: number,
    readonly accountId: string,
    /** The file's text. */
    readonly file: string,
  ) {
    super();
  }
}
