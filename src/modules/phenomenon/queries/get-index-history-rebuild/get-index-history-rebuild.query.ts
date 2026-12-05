import { Query } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { Schemas } from "../../../../libs/api/contract.js";
import type { PhenomenonNotFoundError } from "../../domain/phenomenon.errors.js";

/** Whether a phenomenon's index history is up to date or a rebuild after a bulk load waits or runs (ADR 0032). */
export class GetIndexHistoryRebuildQuery extends Query<Result<Schemas["IndexHistoryRebuild"], PhenomenonNotFoundError>> {
  constructor(
    readonly id: number,
    /** Whether drafts and archived phenomena count, which only admins see. */
    readonly visibility: { includeUnpublished: boolean },
  ) {
    super();
  }
}
