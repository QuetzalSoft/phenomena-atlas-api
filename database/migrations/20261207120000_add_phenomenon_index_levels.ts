import { type Kysely, sql } from "kysely";

// A level name and a recommendation per index color stop. See
// docs/adr/0026-index-levels.md in the system repository.
export async function up(db: Kysely<unknown>): Promise<void> {
  // NULL: no levels, and the map shows none. Phenomena already saved keep NULL. When set,
  // there is one level per color stop, so there are no levels without stops.
  await db.schema
    .alterTable("phenomenon")
    .addColumn("index_levels", "jsonb", (column) =>
      column.check(
        sql`index_levels IS NULL OR (jsonb_typeof(index_levels) = 'array' AND index_color_stops IS NOT NULL AND jsonb_array_length(index_levels) = cardinality(index_color_stops))`,
      ),
    )
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("phenomenon").dropColumn("index_levels").execute();
}
