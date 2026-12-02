import { Query } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { Schemas } from "../../../../libs/api/contract.js";
import type { IndexSnapshotNotFoundError, PhenomenonNotFoundError } from "../../domain/phenomenon.errors.js";

/** One saved computation of a phenomenon's index, from the history its map can go back to. */
export class GetPhenomenonIndexSnapshotQuery extends Query<Result<Schemas["PhenomenonIndex"], PhenomenonNotFoundError | IndexSnapshotNotFoundError>> {
  constructor(
    readonly id: number,
    readonly snapshotId: number,
    /** Whether drafts and archived phenomena count, which only admins see. */
    readonly visibility: { includeUnpublished: boolean },
  ) {
    super();
  }
}
