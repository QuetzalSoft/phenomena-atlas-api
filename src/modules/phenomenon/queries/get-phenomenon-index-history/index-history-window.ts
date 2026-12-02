import { type Kysely, sql } from "kysely";
import type { Database } from "../../../../libs/db/database.js";

/**
 * Where a phenomenon's index history starts, and what it can show: the snapshots computed
 * since the later of the current partition version's creation and the phenomenon's last
 * change, from its current revision and over the current partition (ADR 0023). Undefined
 * when the phenomenon does not exist or the caller cannot see it.
 */
export async function indexHistoryWindow(
  db: Kysely<Database>,
  phenomenonId: number,
  { includeUnpublished }: { includeUnpublished: boolean },
): Promise<{ since: Date; revision: number; partitionVersion: number | null } | undefined> {
  let query = db
    .selectFrom("phenomenon")
    .select((eb) => [
      "phenomenon.revision",
      eb.selectFrom("partition_version").select((inner) => inner.fn.max("number").as("number")).as("partition_version"),
      sql<Date>`greatest(phenomenon.updated_at, (SELECT max(created_at) FROM partition_version))`.as("since"),
    ])
    .where("phenomenon.id", "=", phenomenonId);
  if (!includeUnpublished) {
    query = query.where("phenomenon.status", "=", "published");
  }
  const row = await query.executeTakeFirst();
  return row && { since: row.since, revision: row.revision, partitionVersion: row.partition_version };
}
