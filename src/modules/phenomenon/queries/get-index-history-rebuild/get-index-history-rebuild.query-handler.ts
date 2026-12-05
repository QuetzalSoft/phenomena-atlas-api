import { Inject } from "@nestjs/common";
import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import { type Kysely, sql } from "kysely";
import { err, ok, type Result } from "neverthrow";
import type { Schemas } from "../../../../libs/api/contract.js";
import { DATABASE, type Database } from "../../../../libs/db/database.js";
import { PhenomenonNotFoundError } from "../../domain/phenomenon.errors.js";
import { GetIndexHistoryRebuildQuery } from "./get-index-history-rebuild.query.js";

@QueryHandler(GetIndexHistoryRebuildQuery)
export class GetIndexHistoryRebuildQueryHandler implements IQueryHandler<GetIndexHistoryRebuildQuery> {
  constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  async execute({ id, visibility }: GetIndexHistoryRebuildQuery): Promise<Result<Schemas["IndexHistoryRebuild"], PhenomenonNotFoundError>> {
    let phenomenon = this.db.selectFrom("phenomenon").select("id").where("id", "=", id);
    if (!visibility.includeUnpublished) {
      phenomenon = phenomenon.where("status", "=", "published");
    }
    if ((await phenomenon.executeTakeFirst()) === undefined) {
      return err(new PhenomenonNotFoundError());
    }
    // One row at most. The day is read as text: `pg` would turn a date into a Date at local midnight.
    const { rows } = await sql<{ from_date: string; started_at: Date | null }>`
      SELECT from_date::text AS from_date, started_at FROM phenomenon_index_rebuild_request WHERE phenomenon_id = ${id}
    `.execute(this.db);
    const request = rows[0];
    if (request === undefined) {
      return ok({ state: "up_to_date" });
    }
    return ok({ state: request.started_at === null ? "waiting" : "running", from: request.from_date });
  }
}
