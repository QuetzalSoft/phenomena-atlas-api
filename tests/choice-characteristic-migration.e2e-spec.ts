import { type Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { down, up } from "../database/migrations/20261202120000_rename_category_characteristic_to_choice.js";
import { createDatabase, type Database } from "../src/libs/db/database.js";

const options = [{ key: "firearm", label: "Firearm", weight: 3, retired: false }];
const before = [
  { type: "number", key: "victims", label: "Victims", required: true, retired: false, integer: true },
  { type: "category", key: "weapon", label: "Weapon", required: false, retired: false, options },
  { type: "text", key: "notes", label: "Notes", required: false, retired: false, maxLength: 200 },
];

class RolledBack extends Error {}

describe("the migration renaming the category characteristic type to choice", () => {
  let db: Kysely<Database>;

  beforeAll(() => {
    db = createDatabase(inject("databaseUrl"));
  });

  afterAll(async () => {
    await db.destroy();
  });

  it("rewrites only the type of category characteristics, keeping their order, and reverts", async () => {
    await expect(
      db.transaction().execute(async (trx) => {
        const { rows } = await sql<{ id: number; revision: number }>`
          INSERT INTO phenomenon (name, description, characteristics, weighting_function, refresh_interval_minutes)
          VALUES ('Migrated', '', ${JSON.stringify(before)}::jsonb, '{"kind":"blank"}'::jsonb, 60)
          RETURNING id, revision
        `.execute(trx);
        const inserted = rows[0]!;
        // A migration is written against no schema type.
        const migrationDb = trx as unknown as Kysely<unknown>;
        const read = async () =>
          (
            await sql<{ characteristics: unknown; revision: number }>`
              SELECT characteristics, revision FROM phenomenon WHERE id = ${inserted.id}
            `.execute(trx)
          ).rows[0]!;

        await up(migrationDb);
        const migrated = await read();
        expect(migrated.characteristics).toEqual([before[0], { ...before[1], type: "choice" }, before[2]]);
        expect(migrated.revision).toBe(inserted.revision);

        await down(migrationDb);
        expect((await read()).characteristics).toEqual(before);

        throw new RolledBack();
      }),
    ).rejects.toBeInstanceOf(RolledBack);
  });
});
