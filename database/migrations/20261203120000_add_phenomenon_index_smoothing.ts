import { type Kysely, sql } from "kysely";

// Smoothing a phenomenon's index with its previous value. See
// docs/adr/0021-smoothed-phenomenon-index.md in the system repository.
export async function up(db: Kysely<unknown>): Promise<void> {
  // NULL: not smoothed, which every phenomenon already saved keeps.
  await db.schema
    .alterTable("phenomenon")
    .addColumn("previous_index_weight_percent", "integer", (column) =>
      column.check(sql`previous_index_weight_percent BETWEEN 1 AND 99`),
    )
    .execute();

  // What the next smoothed computation continues from. NULL in the computations made before
  // this, so that each phenomenon's next one reads every report again.
  await db.schema
    .alterTable("phenomenon_index_computation")
    // The greatest id among the phenomenon's reports when it was computed; NULL when there were none.
    .addColumn("last_report_id", "integer")
    // A hash of what the computation read of the weighting function and the characteristics.
    .addColumn("weighting_key", "text")
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("phenomenon_index_computation").dropColumn("weighting_key").dropColumn("last_report_id").execute();
  await db.schema.alterTable("phenomenon").dropColumn("previous_index_weight_percent").execute();
}
