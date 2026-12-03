import { Query } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { Schemas } from "../../../../libs/api/contract.js";
import type { IndexNotComputedError, PhenomenonNotFoundError } from "../../domain/phenomenon.errors.js";

/** The last complete computation of a phenomenon's index. */
export class GetPhenomenonIndexQuery extends Query<Result<Schemas["PhenomenonIndex"], PhenomenonNotFoundError | IndexNotComputedError>> {
  constructor(
    readonly id: number,
    /** Whether drafts and archived phenomena count, which only admins see. */
    readonly visibility: { includeUnpublished: boolean },
  ) {
    super();
  }
}
