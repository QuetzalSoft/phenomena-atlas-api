import { type Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { down, up } from "../database/migrations/20261206120000_replace_index_smoothing_weight_with_half_life.js";
import { createDatabase, type Database } from "../src/libs/db/database.js";

class RolledBack extends Error {}

describe("the migration replacing the smoothing weight with a half-life", () => {
  let db: Kysely<Database>;

  beforeAll(() => {
    db = createDatabase(inject("databaseUrl"));
  });

  afterAll(async () => {
    await db.destroy();
  });

  it("converts each weight to the half-life of the same pace at its refresh interval, with a rest value of 0, and reverts", async () => {
    await expect(
      db.transaction().execute(async (trx) => {
        // A migration is written against no schema type.
        const migrationDb = trx as unknown as Kysely<unknown>;
        // The database is migrated already, so first back to the weights.
        await down(migrationDb);

        // [refresh interval, weight]: 50% every 5 minutes halves every 5 minutes; 80% every
        // hour, every 186; 99% every 30 days would be centuries, so it stops at a year.
        const before = [
          [5, 50],
          [60, 80],
          [43200, 99],
          [60, null],
        ] as const;
        const ids: number[] = [];
        for (const [interval, weight] of before) {
          const { rows } = await sql<{ id: number }>`
            INSERT INTO phenomenon (name, description, characteristics, weighting_function, refresh_interval_minutes, previous_index_weight_percent)
            VALUES ('Migrated', '', '[]'::jsonb, '{"kind":"blank"}'::jsonb, ${interval}, ${weight})
            RETURNING id
          `.execute(trx);
          ids.push(rows[0]!.id);
        }
        const read = async <Row>(columns: ReturnType<typeof sql>) =>
          (await sql<Row>`SELECT ${columns} FROM phenomenon WHERE id = ANY(${ids}) ORDER BY id`.execute(trx)).rows;

        await up(migrationDb);
        expect(await read(sql`index_half_life_minutes, index_rest_value`)).toEqual([
          { index_half_life_minutes: 5, index_rest_value: 0 },
          { index_half_life_minutes: 186, index_rest_value: 0 },
          { index_half_life_minutes: 525600, index_rest_value: 0 },
          { index_half_life_minutes: null, index_rest_value: null },
        ]);
        await expect(sql`UPDATE phenomenon SET index_rest_value = NULL WHERE id = ${ids[0]}`.execute(trx)).rejects.toThrow(/phenomenon_index_smoothing_whole/);

        throw new RolledBack();
      }),
    ).rejects.toBeInstanceOf(RolledBack);
  });

  it("reverts each half-life to the weight of the same pace at its refresh interval", async () => {
    await expect(
      db.transaction().execute(async (trx) => {
        const { rows } = await sql<{ id: number }>`
          INSERT INTO phenomenon (name, description, characteristics, weighting_function, refresh_interval_minutes, index_half_life_minutes, index_rest_value)
          VALUES ('Migrated', '', '[]'::jsonb, '{"kind":"blank"}'::jsonb, 5, 5, 3), ('Migrated', '', '[]'::jsonb, '{"kind":"blank"}'::jsonb, 60, 186, 0)
          RETURNING id
        `.execute(trx);
        await down(trx as unknown as Kysely<unknown>);
        const reverted = await sql<{ previous_index_weight_percent: number }>`
          SELECT previous_index_weight_percent FROM phenomenon WHERE id = ANY(${rows.map((row) => row.id)}) ORDER BY id
        `.execute(trx);
        expect(reverted.rows).toEqual([{ previous_index_weight_percent: 50 }, { previous_index_weight_percent: 80 }]);

        throw new RolledBack();
      }),
    ).rejects.toBeInstanceOf(RolledBack);
  });
});
