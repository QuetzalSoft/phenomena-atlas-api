import { createHash } from "node:crypto";
import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { err, ok, type Result } from "neverthrow";
import { PhenomenonIndexRebuildRequests, PhenomenonNotFoundError, PhenomenonReader } from "../../../phenomenon/phenomenon.public.js";
import { RegionReader } from "../../../region/region.public.js";
import type { IncidentReportRepositoryPort } from "../../database/incident-report.repository.port.js";
import { maxProblems, readIncidentReportCsv } from "../../domain/incident-report-csv.js";
import { IncidentReportLoadDuplicateError, InvalidIncidentReportLoadError, type RowProblem } from "../../domain/incident-report-load.errors.js";
import { PhenomenonNotAcceptingReportsError } from "../../domain/incident-report.errors.js";
import { INCIDENT_REPORT_REPOSITORY } from "../../incident-report.di-tokens.js";
import { today } from "../../today.js";
import { type IncidentReportLoadSummary, LoadIncidentReportsCommand, type LoadIncidentReportsError } from "./load-incident-reports.command.js";

@CommandHandler(LoadIncidentReportsCommand)
export class LoadIncidentReportsService implements ICommandHandler<LoadIncidentReportsCommand> {
  constructor(
    @Inject(INCIDENT_REPORT_REPOSITORY) private readonly reports: IncidentReportRepositoryPort,
    private readonly phenomena: PhenomenonReader,
    private readonly regions: RegionReader,
    private readonly rebuilds: PhenomenonIndexRebuildRequests,
  ) {}

  execute({ phenomenonId, accountId, file }: LoadIncidentReportsCommand): Promise<Result<IncidentReportLoadSummary, LoadIncidentReportsError>> {
    // As when filing one report: the phenomenon and the partition stay as read until the whole
    // file is stored, so no row is checked against a definition or a region that then changes.
    return this.reports.transaction(async () => {
      const phenomenon = await this.phenomena.findShared(phenomenonId);
      if (!phenomenon) {
        return err(new PhenomenonNotFoundError());
      }
      if (phenomenon.status !== "published") {
        return err(new PhenomenonNotAcceptingReportsError());
      }

      const fileHash = createHash("sha256").update(file, "utf8").digest("hex");
      if (await this.reports.loadExists(phenomenonId, fileHash)) {
        return err(new IncidentReportLoadDuplicateError());
      }

      const read = readIncidentReportCsv(file, phenomenon.characteristics, today());
      if (read.isErr()) {
        return err(read.error);
      }
      const { rows, problems } = read.value;

      const known = await this.regions.findCurrentIdsShared(rows.map(({ draft }) => draft.regionId));
      const regionProblems: RowProblem[] = rows
        .filter(({ draft }) => !known.has(draft.regionId))
        .map(({ row }) => ({ row, column: "regionId", code: "region_not_found", message: "The region is not part of the current partition." }));

      const all = [...problems, ...regionProblems].sort((a, b) => a.row - b.row);
      if (all.length > 0) {
        return err(new InvalidIncidentReportLoadError(all.slice(0, maxProblems), all.length > maxProblems));
      }

      const { id, createdAt } = await this.reports.insertLoad({ phenomenonId, accountId, fileHash, reports: rows.map(({ draft }) => draft) });
      // Reports about the past change the history of the index, which is rebuilt from the earliest
      // day of the file (ADR 0032). The day is a YYYY-MM-DD text, so the smallest sorts first.
      await this.rebuilds.request(phenomenonId, rows.map(({ draft }) => draft.occurredOn).reduce((earliest, day) => (day < earliest ? day : earliest)));
      return ok({ id, phenomenonId, reportCount: rows.length, createdAt });
    });
  }
}
