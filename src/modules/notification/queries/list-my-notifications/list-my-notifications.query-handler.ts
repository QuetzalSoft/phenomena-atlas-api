import { Inject } from "@nestjs/common";
import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import { type Kysely, sql } from "kysely";
import { err, ok, type Result } from "neverthrow";
import type { Schemas } from "../../../../libs/api/contract.js";
import { DATABASE, type Database } from "../../../../libs/db/database.js";
import { decodeCursor, encodeCursor, type InvalidCursorError } from "../notification-cursor.js";
import { ListMyNotificationsQuery } from "./list-my-notifications.query.js";

/** As PostgreSQL renders a time to the microsecond, in UTC. */
const isoMicroseconds = (column: string) => sql<string>`to_char(${sql.ref(column)} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

@QueryHandler(ListMyNotificationsQuery)
export class ListMyNotificationsQueryHandler implements IQueryHandler<ListMyNotificationsQuery> {
  constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  /** Only the mails the server accepted, most recently sent first. */
  async execute({ accountId, limit, cursor, phenomenonId }: ListMyNotificationsQuery): Promise<Result<Schemas["NotificationPage"], InvalidCursorError>> {
    let query = this.db
      .selectFrom("notification_delivery as d")
      .innerJoin("phenomenon as p", "p.id", "d.phenomenon_id")
      .select(["d.id", "d.phenomenon_id", "p.name", "d.snapshot_id", "d.computed_at", "d.sent_at"])
      .select(isoMicroseconds("d.sent_at").as("cursor_sent_at"))
      .select((eb) =>
        eb
          .selectFrom("notification_delivery_region as r")
          .select(
            sql<{ regionId: number; previousValue: number; newValue: number }[]>`json_agg(json_build_object('regionId', r.region_id, 'previousValue', r.previous_value, 'newValue', r.new_value) ORDER BY r.position)`.as(
              "regions",
            ),
          )
          .whereRef("r.delivery_id", "=", "d.id")
          .as("regions"),
      )
      .where("d.account_id", "=", accountId)
      .where("d.sent_at", "is not", null)
      .orderBy("d.sent_at", "desc")
      .orderBy("d.id", "desc")
      // One extra row tells whether another page follows.
      .limit(limit + 1);
    if (phenomenonId !== undefined) {
      query = query.where("d.phenomenon_id", "=", phenomenonId);
    }
    if (cursor !== undefined) {
      const after = decodeCursor(cursor);
      if (after.isErr()) {
        return err(after.error);
      }
      query = query.where(sql<boolean>`(d.sent_at, d.id) < (${after.value.sentAt}::timestamptz, ${after.value.id}::integer)`);
    }
    const rows = await query.execute();

    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return ok({
      items: page.map((row) => ({
        phenomenonId: row.phenomenon_id,
        phenomenonName: row.name,
        snapshotId: row.snapshot_id,
        computedAt: row.computed_at.toISOString(),
        sentAt: (row.sent_at as Date).toISOString(),
        regions: row.regions ?? [],
      })),
      ...(rows.length > limit && last && { nextCursor: encodeCursor({ sentAt: last.cursor_sent_at, id: last.id }) }),
    });
  }
}
