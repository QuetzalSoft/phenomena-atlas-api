import { Query } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { Schemas } from "../../../../libs/api/contract.js";
import type { PhenomenonNotFoundError } from "../../domain/phenomenon.errors.js";

/** The saved computations of a phenomenon's index that its map can go back to. */
export class GetPhenomenonIndexHistoryQuery extends Query<Result<Schemas["PhenomenonIndexHistory"], PhenomenonNotFoundError>> {
  constructor(
    readonly id: number,
    /** Whether drafts and archived phenomena count, which only admins see. */
    readonly visibility: { includeUnpublished: boolean },
  ) {
    super();
  }
}
