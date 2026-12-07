import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import { err, ok, type Result } from "neverthrow";
import { formatCsv } from "../../../../libs/csv/format-csv.js";
import { PhenomenonNotFoundError, PhenomenonReader } from "../../../phenomenon/phenomenon.public.js";
import { GetIncidentReportLoadTemplateQuery } from "./get-incident-report-load-template.query.js";

@QueryHandler(GetIncidentReportLoadTemplateQuery)
export class GetIncidentReportLoadTemplateQueryHandler implements IQueryHandler<GetIncidentReportLoadTemplateQuery> {
  constructor(private readonly phenomena: PhenomenonReader) {}

  async execute({ phenomenonId }: GetIncidentReportLoadTemplateQuery): Promise<Result<string, PhenomenonNotFoundError>> {
    const phenomenon = await this.phenomena.findShared(phenomenonId);
    if (!phenomenon) {
      return err(new PhenomenonNotFoundError());
    }
    const keys = phenomenon.characteristics.filter((characteristic) => !characteristic.retired).map((characteristic) => characteristic.key);
    return ok(formatCsv([["regionId", "occurredOn", "description", ...keys]]));
  }
}
