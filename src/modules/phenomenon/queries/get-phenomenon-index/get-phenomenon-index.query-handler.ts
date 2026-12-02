import { Inject } from "@nestjs/common";
import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import type { Kysely } from "kysely";
import { err, ok, type Result } from "neverthrow";
import type { Schemas } from "../../../../libs/api/contract.js";
import { DATABASE, type Database } from "../../../../libs/db/database.js";
import { IndexNotComputedError, PhenomenonNotFoundError } from "../../domain/phenomenon.errors.js";
import { GetPhenomenonIndexQuery } from "./get-phenomenon-index.query.js";

@QueryHandler(GetPhenomenonIndexQuery)
export class GetPhenomenonIndexQueryHandler implements IQueryHandler<GetPhenomenonIndexQuery> {
  constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  execute({ id, visibility }: GetPhenomenonIndexQuery): Promise<Result<Schemas["PhenomenonIndex"], PhenomenonNotFoundError | IndexNotComputedError>> {
    // Repeatable read, so the computation and its values come from the same snapshot even
    // if a new computation commits in between (ADR 0016).
    return this.db
      .transaction()
      .setIsolationLevel("repeatable read")
      .setAccessMode("read only")
      .execute(async (trx) => {
        let phenomenon = trx.selectFrom("phenomenon").select("id").where("id", "=", id);
        if (!visibility.includeUnpublished) {
          phenomenon = phenomenon.where("status", "=", "published");
        }
        if (!(await phenomenon.executeTakeFirst())) {
          return err(new PhenomenonNotFoundError());
        }
        const computation = await trx
          .selectFrom("phenomenon_index_computation")
          .select(["computed_at", "phenomenon_revision", "partition_version"])
          .where("phenomenon_id", "=", id)
          .executeTakeFirst();
        if (!computation) {
          return err(new IndexNotComputedError());
        }
        const regions = await trx
          .selectFrom("phenomenon_index")
          .select(["region_id", "value"])
          .where("phenomenon_id", "=", id)
          .orderBy("region_id")
          .execute();
        return ok({
          phenomenonId: id,
          computedAt: computation.computed_at.toISOString(),
          phenomenonRevision: computation.phenomenon_revision,
          partitionVersion: computation.partition_version,
          regions: regions.map((region) => ({ regionId: region.region_id, value: region.value })),
        });
      });
  }
}
