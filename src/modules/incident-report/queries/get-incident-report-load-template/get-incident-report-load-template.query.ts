import { Query } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { PhenomenonNotFoundError } from "../../../phenomenon/phenomenon.public.js";

/** The header row of the CSV file a load takes for a phenomenon, as CSV text. */
export class GetIncidentReportLoadTemplateQuery extends Query<Result<string, PhenomenonNotFoundError>> {
  constructor(readonly phenomenonId: number) {
    super();
  }
}
