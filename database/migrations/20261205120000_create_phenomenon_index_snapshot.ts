import { type Kysely, sql } from "kysely";

// The phenomenon index's history. See docs/adr/0023-index-history.md in the system repository:
// every computation that changes the index is saved, one row per computation, with its values
// as two arrays aligned by region and sorted by region id.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("phenomenon_index_snapshot")
    .addColumn("id", "integer", (column) => column.primaryKey().generatedAlwaysAsIdentity())
    .addColumn("phenomenon_id", "integer", (column) => column.notNull().references("phenomenon.id").onDelete("cascade"))
    // The computation's own computed_at, revision and partition version.
    .addColumn("computed_at", "timestamptz", (column) => column.notNull())
    .addColumn("phenomenon_revision", "integer", (column) => column.notNull().check(sql`phenomenon_revision >= 1`))
    .addColumn("partition_version", "integer", (column) => column.notNull().references("partition_version.number"))
    .addColumn("region_ids", sql`integer[]`, (column) => column.notNull())
    // NULL in the array: the region had no index.
    .addColumn("index_values", sql`double precision[]`, (column) => column.notNull())
    .addCheckConstraint("phenomenon_index_snapshot_aligned", sql`cardinality(region_ids) = cardinality(index_values)`)
    .execute();

  await db.schema
    .createIndex("phenomenon_index_snapshot_phenomenon_computed_at")
    .on("phenomenon_index_snapshot")
    .columns(["phenomenon_id", "computed_at"])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("phenomenon_index_snapshot").execute();
}
