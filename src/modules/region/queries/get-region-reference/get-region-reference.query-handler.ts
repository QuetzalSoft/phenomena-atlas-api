import { Inject } from "@nestjs/common";
import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import type { Kysely } from "kysely";
import { err, ok, type Result } from "neverthrow";
import { formatCsv } from "../../../../libs/csv/format-csv.js";
import { DATABASE, type Database } from "../../../../libs/db/database.js";
import { PartitionNotLoadedError } from "../../domain/region.errors.js";
import { GetRegionReferenceQuery } from "./get-region-reference.query.js";

@QueryHandler(GetRegionReferenceQuery)
export class GetRegionReferenceQueryHandler implements IQueryHandler<GetRegionReferenceQuery> {
  constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  async execute(): Promise<Result<string, PartitionNotLoadedError>> {
    const version = await this.db.selectFrom("partition_version").select("number").orderBy("number", "desc").limit(1).executeTakeFirst();
    if (!version) {
      return err(new PartitionNotLoadedError());
    }
    const rows = await this.db
      .selectFrom("region_state as s")
      .innerJoin("region as r", "r.id", "s.region_id")
      .select(["r.id", "r.municipality_code", "s.name"])
      .where("s.valid_from", "<=", version.number)
      .where((eb) => eb.or([eb("s.valid_to", "is", null), eb("s.valid_to", ">", version.number)]))
      .orderBy("r.id")
      .execute();
    return ok(formatCsv([["regionId", "name", "municipalityCode"], ...rows.map((row) => [String(row.id), row.name, row.municipality_code])]));
  }
}
