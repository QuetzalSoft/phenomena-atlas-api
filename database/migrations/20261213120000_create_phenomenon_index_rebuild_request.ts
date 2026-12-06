import { type Kysely, sql } from "kysely";

// Rebuilding the index history after a bulk load of reports from the past. See
// docs/adr/0032-index-history-rebuild-after-a-bulk-load.md in the system repository: a load asks
// for a rebuild from the earliest day of its reports, and several loads in a row ask for one.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("phenomenon_index_rebuild_request")
    // One request per phenomenon at most: a new one keeps the earlier day.
    .addColumn("phenomenon_id", "integer", (column) => column.primaryKey().references("phenomenon.id").onDelete("cascade"))
    // The first day the rebuild covers, in the metropolitan area.
    .addColumn("from_date", "date", (column) => column.notNull())
    .addColumn("requested_at", "timestamptz", (column) => column.notNull().defaultTo(sql`now()`))
    // NULL while it waits, the start of its work while it runs.
    .addColumn("started_at", "timestamptz")
    .execute();

  // Snapshots a rebuild wrote, so that what compares computations can tell them from live ones.
  await db.schema
    .alterTable("phenomenon_index_snapshot")
    .addColumn("rebuilt", "boolean", (column) => column.notNull().defaultTo(false))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("phenomenon_index_snapshot").dropColumn("rebuilt").execute();
  await db.schema.dropTable("phenomenon_index_rebuild_request").execute();
}
