import { type Kysely, sql } from "kysely";

// Smoothing a phenomenon's index by a half-life and a rest value, instead of a weight of the
// previous computation. See docs/adr/0024-index-smoothing-half-life.md in the system repository.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable("phenomenon")
    .addColumn("index_half_life_minutes", "integer", (column) => column.check(sql`index_half_life_minutes BETWEEN 1 AND 525600`))
    .addColumn("index_rest_value", "double precision", (column) =>
      column.check(sql`index_rest_value NOT IN ('NaN', 'Infinity', '-Infinity')`),
    )
    .execute();
  await db.schema
    .alterTable("phenomenon")
    .addCheckConstraint("phenomenon_index_smoothing_whole", sql`(index_half_life_minutes IS NULL) = (index_rest_value IS NULL)`)
    .execute();

  // The half-life that keeps the same pace at the current refresh interval: a weight p kept
  // per interval is half kept after interval * ln 2 / ln(100 / p).
  await sql`
    UPDATE phenomenon
    SET index_half_life_minutes = least(525600, greatest(1, round(refresh_interval_minutes * ln(2) / ln(100.0 / previous_index_weight_percent)))),
      index_rest_value = 0
    WHERE previous_index_weight_percent IS NOT NULL
  `.execute(db);

  await db.schema.alterTable("phenomenon").dropColumn("previous_index_weight_percent").execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable("phenomenon")
    .addColumn("previous_index_weight_percent", "integer", (column) =>
      column.check(sql`previous_index_weight_percent BETWEEN 1 AND 99`),
    )
    .execute();

  // The weight kept per refresh interval at the same pace. The rest value has no equivalent.
  await sql`
    UPDATE phenomenon
    SET previous_index_weight_percent = least(99, greatest(1, round(100 * power(0.5, refresh_interval_minutes::double precision / index_half_life_minutes))))
    WHERE index_half_life_minutes IS NOT NULL
  `.execute(db);

  await db.schema.alterTable("phenomenon").dropConstraint("phenomenon_index_smoothing_whole").execute();
  await db.schema.alterTable("phenomenon").dropColumn("index_rest_value").dropColumn("index_half_life_minutes").execute();
}
