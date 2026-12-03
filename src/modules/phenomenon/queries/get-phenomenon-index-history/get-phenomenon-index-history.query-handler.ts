import { Inject } from "@nestjs/common";
import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import type { Kysely } from "kysely";
import { err, ok, type Result } from "neverthrow";
import type { Schemas } from "../../../../libs/api/contract.js";
import { DATABASE, type Database } from "../../../../libs/db/database.js";
import { PhenomenonNotFoundError } from "../../domain/phenomenon.errors.js";
import { GetPhenomenonIndexHistoryQuery } from "./get-phenomenon-index-history.query.js";
import { indexHistoryWindow } from "./index-history-window.js";

@QueryHandler(GetPhenomenonIndexHistoryQuery)
export class GetPhenomenonIndexHistoryQueryHandler implements IQueryHandler<GetPhenomenonIndexHistoryQuery> {
  constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  execute({ id, visibility }: GetPhenomenonIndexHistoryQuery): Promise<Result<Schemas["PhenomenonIndexHistory"], PhenomenonNotFoundError>> {
    return this.db
      .transaction()
      .setIsolationLevel("repeatable read")
      .setAccessMode("read only")
      .execute(async (trx) => {
        const window = await indexHistoryWindow(trx, id, visibility);
        if (!window) {
          return err(new PhenomenonNotFoundError());
        }
        const snapshots =
          window.partitionVersion === null
            ? []
            : await trx
                .selectFrom("phenomenon_index_snapshot")
                .select(["id", "computed_at"])
                .where("phenomenon_id", "=", id)
                .where("phenomenon_revision", "=", window.revision)
                .where("partition_version", "=", window.partitionVersion)
                .where("computed_at", ">=", window.since)
                .orderBy("computed_at")
                .orderBy("id")
                .execute();
        return ok({
          since: window.since.toISOString(),
          items: snapshots.map((snapshot) => ({ snapshotId: snapshot.id, computedAt: snapshot.computed_at.toISOString() })),
        });
      });
  }
}
