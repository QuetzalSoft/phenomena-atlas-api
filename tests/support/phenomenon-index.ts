import { type Kysely, sql } from "kysely";
import type { Database } from "../../src/libs/db/database.js";
import type { ChoiceCharacteristic, Characteristic } from "../../src/modules/phenomenon/domain/characteristic.js";
import type { AggregateFunction, WeightingExpression, WeightingOperator } from "../../src/modules/phenomenon/domain/weighting-expression.js";

// Rows written directly for the specs of the phenomenon index. The partition, phenomenon and
// report rules belong to their modules and are tested there.

/** A square of about a kilometre, as a MultiPolygon in WKT. */
export const square = (west: number, south: number, width = 0.01) =>
  `MULTIPOLYGON(((${west} ${south}, ${west + width} ${south}, ${west + width} ${south + 0.01}, ${west} ${south + 0.01}, ${west} ${south})))`;

/**
 * Version 1 has Centro (1, population 100), Norte (2, 50, north of Centro), Vacío (3, 0, east
 * of Centro) and Oeste (4, 20, west of Centro).
 */
export async function seedPartition(db: Kysely<Database>): Promise<void> {
  await sql`INSERT INTO municipality (code, name, geometry) VALUES ('14039', 'Guadalajara', ST_GeomFromText(${square(-103.42, 20.6, 0.04)}, 4326))`.execute(db);
  await sql`INSERT INTO partition_version (number) VALUES (1)`.execute(db);
  await sql`INSERT INTO region (municipality_code, created_in) VALUES ('14039', 1), ('14039', 1), ('14039', 1), ('14039', 1)`.execute(db);
  await sql`
    INSERT INTO region_state (region_id, valid_from, name, population, geometry) VALUES
      (1, 1, 'Centro', 100, ST_GeomFromText(${square(-103.4, 20.6)}, 4326)),
      (2, 1, 'Norte', 50, ST_GeomFromText(${square(-103.4, 20.61)}, 4326)),
      (3, 1, 'Vacío', 0, ST_GeomFromText(${square(-103.39, 20.6)}, 4326)),
      (4, 1, 'Oeste', 20, ST_GeomFromText(${square(-103.41, 20.6)}, 4326))
  `.execute(db);
}

/** An account to author reports, by its id. */
export async function createAuthor(db: Kysely<Database>, subject = "index-author"): Promise<string> {
  const { id } = await db.insertInto("account").values({ subject }).returning("id").executeTakeFirstOrThrow();
  return id;
}

export const victims: Characteristic = { type: "number", key: "victims", label: "Victims", required: true, retired: false, integer: true };
export const armed: Characteristic = { type: "boolean", key: "armed", label: "Armed", required: false, retired: false };
/** Fists is retired, but its reports still count at its weight. */
export const weapon: ChoiceCharacteristic = {
  type: "choice",
  key: "weapon",
  label: "Weapon",
  required: false,
  retired: false,
  options: [
    { key: "knife", label: "Knife", weight: 2, retired: false },
    { key: "gun", label: "Gun", weight: 5, retired: false },
    { key: "fists", label: "Fists", weight: 1, retired: true },
  ],
};

/** The category every phenomenon here is in, created on first use, by its id. */
async function testCategory(db: Kysely<Database>): Promise<number> {
  await db
    .insertInto("category")
    .values({ name: "Index tests", name_key: "index tests", description: "" })
    .onConflict((conflict) => conflict.column("name_key").doNothing())
    .execute();
  const { id } = await db.selectFrom("category").select("id").where("name_key", "=", "index tests").executeTakeFirstOrThrow();
  return id;
}

export const count: WeightingExpression = { kind: "aggregate", function: "count" };
export const of = (fn: AggregateFunction, key: string): WeightingExpression => ({ kind: "aggregate", function: fn, characteristicKey: key });
export const number = (value: number): WeightingExpression => ({ kind: "number", value });
export const population: WeightingExpression = { kind: "population" };
export const operation = (operator: WeightingOperator, left: WeightingExpression, right: WeightingExpression): WeightingExpression => ({
  kind: "operation",
  operator,
  left,
  right,
});

/**
 * A phenomenon with those characteristics, `victims` alone by default, in a category, by its
 * id. Not smoothed unless a smoothing is given.
 */
export async function insertPhenomenon(
  db: Kysely<Database>,
  weightingFunction: WeightingExpression,
  {
    status = "published",
    revision = 2,
    characteristics = [victims],
    indexSmoothing = null,
  }: {
    status?: "draft" | "published" | "archived";
    revision?: number;
    characteristics?: Characteristic[];
    indexSmoothing?: { halfLifeMinutes: number; restValue: number } | null;
  } = {},
): Promise<number> {
  const categoryId = await testCategory(db);
  const { id } = await db
    .insertInto("phenomenon")
    .values({
      name: "Gender violence",
      description: "",
      status,
      characteristics: JSON.stringify(characteristics),
      weighting_function: JSON.stringify(weightingFunction),
      revision,
      map_revision: revision,
      refresh_interval_minutes: 60,
      category_id: categoryId,
      index_half_life_minutes: indexSmoothing?.halfLifeMinutes ?? null,
      index_rest_value: indexSmoothing?.restValue ?? null,
      index_color_stops: [0, 10],
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

/** One report per entry, in that region, with those values. */
export async function fileReports(
  db: Kysely<Database>,
  author: string,
  phenomenonId: number,
  reports: [regionId: number, values: Record<string, unknown>][],
): Promise<void> {
  await db
    .insertInto("incident_report")
    .values(
      reports.map(([regionId, values]) => ({
        phenomenon_id: phenomenonId,
        region_id: regionId,
        author_account_id: author,
        occurred_on: "2026-11-01",
        characteristic_values: JSON.stringify(values),
      })),
    )
    .execute();
}

/** The stored index, by region id. */
export async function indexOf(db: Kysely<Database>, phenomenonId: number): Promise<Record<number, number | null>> {
  const rows = await db
    .selectFrom("phenomenon_index")
    .select(["region_id", "value"])
    .where("phenomenon_id", "=", phenomenonId)
    .orderBy("region_id")
    .execute();
  return Object.fromEntries(rows.map((row) => [row.region_id, row.value]));
}

export function computationOf(db: Kysely<Database>, phenomenonId: number) {
  return db.selectFrom("phenomenon_index_computation").selectAll().where("phenomenon_id", "=", phenomenonId).executeTakeFirst();
}

/**
 * Puts the phenomenon's last computation `minutes` before the database's clock now, as if
 * exactly that much time went by before the next one. A smoothed index keeps half of its
 * previous values per half-life. Measured from now rather than from when it was computed, so
 * the real time the test took since then, which grows when the machine is busy, is not added.
 */
export async function elapse(db: Kysely<Database>, phenomenonId: number, minutes: number): Promise<void> {
  await db
    .updateTable("phenomenon_index_computation")
    .set({ computed_at: sql<Date>`clock_timestamp() - make_interval(mins => ${minutes})` })
    .where("phenomenon_id", "=", phenomenonId)
    .execute();
}
