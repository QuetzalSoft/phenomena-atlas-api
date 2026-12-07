import { type Kysely, sql } from "kysely";
import type { Database } from "../../../../libs/db/database.js";

/**
 * Where a phenomenon's index history starts, and what it can show: the snapshots computed
 * since the later of the current partition version's creation and the phenomenon's last
 * change that can change its map, from that revision and over the current partition (ADR 0023,
 * ADR 0030). A rebuild of the history after a bulk load (ADR 0032) writes snapshots of the past
 * with the current stamps, so the history starts at the earliest snapshot from which every later
 * one has them, when that is before. Undefined when the phenomenon does not exist or the caller
 * cannot see it.
 */
export async function indexHistoryWindow(
  db: Kysely<Database>,
  phenomenonId: number,
  { includeUnpublished }: { includeUnpublished: boolean },
): Promise<{ since: Date; revision: number; partitionVersion: number | null } | undefined> {
  let query = db
    .selectFrom("phenomenon")
    .select((eb) => [
      // A change to the formal complaint alone does not change the map (ADR 0030).
      "phenomenon.map_revision as revision",
      eb.selectFrom("partition_version").select((inner) => inner.fn.max("number").as("number")).as("partition_version"),
      // least() leaves out the NULL of a history with no snapshot of the current stamps.
      sql<Date>`least(
        greatest(phenomenon.map_changed_at, (SELECT max(created_at) FROM partition_version)),
        (
          SELECT min(snapshot.computed_at)
          FROM phenomenon_index_snapshot AS snapshot
          WHERE snapshot.phenomenon_id = phenomenon.id
            AND snapshot.computed_at > coalesce((
              SELECT max(other.computed_at)
              FROM phenomenon_index_snapshot AS other
              WHERE other.phenomenon_id = phenomenon.id
                AND (other.phenomenon_revision <> phenomenon.map_revision OR other.partition_version <> (SELECT max(number) FROM partition_version))
            ), '-infinity'::timestamptz)
        )
      )`.as("since"),
    ])
    .where("phenomenon.id", "=", phenomenonId);
  if (!includeUnpublished) {
    query = query.where("phenomenon.status", "=", "published");
  }
  const row = await query.executeTakeFirst();
  return row && { since: row.since, revision: row.revision, partitionVersion: row.partition_version };
}
