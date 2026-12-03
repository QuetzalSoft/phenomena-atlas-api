import { type Kysely, sql } from "kysely";

// Where a phenomenon's map turns from green to red. See
// docs/adr/0022-index-color-stops.md in the system repository.
export async function up(db: Kysely<unknown>): Promise<void> {
  // NULL: none yet. Phenomena already saved keep NULL until an admin sets them, as with
  // categories; publishing needs them.
  await db.schema
    .alterTable("phenomenon")
    .addColumn("index_color_stops", sql`double precision[]`, (column) =>
      column.check(sql`cardinality(index_color_stops) BETWEEN 2 AND 7`),
    )
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("phenomenon").dropColumn("index_color_stops").execute();
}
