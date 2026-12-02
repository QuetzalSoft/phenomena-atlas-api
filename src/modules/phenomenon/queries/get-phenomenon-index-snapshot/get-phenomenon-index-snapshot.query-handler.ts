import { Inject } from "@nestjs/common";
import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import type { Kysely } from "kysely";
import { err, ok, type Result } from "neverthrow";
import type { Schemas } from "../../../../libs/api/contract.js";
import { DATABASE, type Database } from "../../../../libs/db/database.js";
import { IndexSnapshotNotFoundError, PhenomenonNotFoundError } from "../../domain/phenomenon.errors.js";
import { indexHistoryWindow } from "../get-phenomenon-index-history/index-history-window.js";
import { GetPhenomenonIndexSnapshotQuery } from "./get-phenomenon-index-snapshot.query.js";

@QueryHandler(GetPhenomenonIndexSnapshotQuery)
export class GetPhenomenonIndexSnapshotQueryHandler implements IQueryHandler<GetPhenomenonIndexSnapshotQuery> {
  constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  execute({
    id,
    snapshotId,
    visibility,
  }: GetPhenomenonIndexSnapshotQuery): Promise<Result<Schemas["PhenomenonIndex"], PhenomenonNotFoundError | IndexSnapshotNotFoundError>> {
    return this.db
      .transaction()
      .setIsolationLevel("repeatable read")
      .setAccessMode("read only")
      .execute(async (trx) => {
        const window = await indexHistoryWindow(trx, id, visibility);
        if (!window) {
          return err(new PhenomenonNotFoundError());
        }
        // Outside the history is the same as missing: the map cannot go back to it.
        const snapshot =
          window.partitionVersion === null
            ? undefined
            : await trx
                .selectFrom("phenomenon_index_snapshot")
                .select(["computed_at", "phenomenon_revision", "partition_version", "region_ids", "index_values"])
                .where("id", "=", snapshotId)
                .where("phenomenon_id", "=", id)
                .where("phenomenon_revision", "=", window.revision)
                .where("partition_version", "=", window.partitionVersion)
                .where("computed_at", ">=", window.since)
                .executeTakeFirst();
        if (!snapshot) {
          return err(new IndexSnapshotNotFoundError());
        }
        return ok({
          phenomenonId: id,
          computedAt: snapshot.computed_at.toISOString(),
          phenomenonRevision: snapshot.phenomenon_revision,
          partitionVersion: snapshot.partition_version,
          regions: snapshot.region_ids.map((regionId, index) => ({ regionId, value: snapshot.index_values[index] ?? null })),
        });
      });
  }
}
