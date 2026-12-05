import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { err, ok, type Result } from "neverthrow";
import { PhenomenonNotFoundError, PhenomenonReader } from "../../../phenomenon/phenomenon.public.js";
import { RegionReader } from "../../../region/region.public.js";
import type { IncidentReportRepositoryPort } from "../../database/incident-report.repository.port.js";
import { checkIncidentReport } from "../../domain/incident-report.js";
import { RegionNotFoundError } from "../../domain/incident-report.errors.js";
import { INCIDENT_REPORT_REPOSITORY } from "../../incident-report.di-tokens.js";
import { today } from "../../today.js";
import { FileIncidentReportCommand, type FileIncidentReportError } from "./file-incident-report.command.js";

@CommandHandler(FileIncidentReportCommand)
export class FileIncidentReportService implements ICommandHandler<FileIncidentReportCommand> {
  constructor(
    @Inject(INCIDENT_REPORT_REPOSITORY) private readonly reports: IncidentReportRepositoryPort,
    private readonly phenomena: PhenomenonReader,
    private readonly regions: RegionReader,
  ) {}

  execute({ phenomenonId, authorAccountId, draft, callerSeesUnpublished }: FileIncidentReportCommand): Promise<Result<number, FileIncidentReportError>> {
    // The phenomenon and the partition stay as read until the report is stored, so it is
    // never filed against a definition or a region that changed in between.
    return this.reports.transaction(async () => {
      const phenomenon = await this.phenomena.findShared(phenomenonId);
      if (!phenomenon || (phenomenon.status !== "published" && !callerSeesUnpublished)) {
        return err(new PhenomenonNotFoundError());
      }
      const checked = checkIncidentReport(draft, phenomenon, today());
      if (checked.isErr()) {
        return err(checked.error);
      }
      if (!(await this.regions.findCurrentShared(draft.regionId))) {
        return err(new RegionNotFoundError());
      }
      return ok(await this.reports.insert({ ...draft, phenomenonId, authorAccountId }));
    });
  }
}
