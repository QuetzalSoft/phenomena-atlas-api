import { type Kysely, sql } from "kysely";
import { NO_MIGRATIONS } from "kysely/migration";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../src/libs/db/database.js";
import { createMigrator, throwIfFailed } from "../src/libs/db/migrator.js";
import { createIsolatedDatabase } from "./support/database.js";

/**
 * Everything a migration can create, read from the catalog by name, so that two databases
 * migrated by different routes can be compared. Kysely's own bookkeeping is left out.
 */
async function schemaOf(db: Kysely<Database>) {
  const own = sql`n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast') AND n.nspname NOT LIKE 'pg_temp%'`;
  const rows = async (query: ReturnType<typeof sql<{ item: string }>>) => (await query.execute(db)).rows.map((row) => row.item);
  return {
    extensions: await rows(sql`SELECT extname || ' ' || extversion AS item FROM pg_extension ORDER BY 1`),
    schemas: await rows(sql`SELECT nspname AS item FROM pg_namespace n WHERE ${own} ORDER BY 1`),
    columns: await rows(sql`
      SELECT n.nspname || '.' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
        || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END
        || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '')
        || CASE WHEN a.attgenerated <> '' THEN ' generated' ELSE '' END AS item
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE ${own} AND c.relkind IN ('r', 'p', 'v', 'm') AND a.attnum > 0 AND NOT a.attisdropped
        AND c.relname NOT LIKE 'kysely_migration%'
      ORDER BY n.nspname, c.relname, a.attname
    `),
    constraints: await rows(sql`
      SELECT n.nspname || '.' || c.relname || ' ' || k.conname || ' ' || pg_get_constraintdef(k.oid) AS item
      FROM pg_constraint k
      JOIN pg_class c ON c.oid = k.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${own} AND c.relname NOT LIKE 'kysely_migration%'
      ORDER BY 1
    `),
    indexes: await rows(sql`
      SELECT indexdef AS item FROM pg_indexes n
      WHERE n.schemaname NOT IN ('pg_catalog', 'information_schema') AND tablename NOT LIKE 'kysely_migration%'
      ORDER BY 1
    `),
    functions: await rows(sql`
      SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || md5(p.prosrc) AS item
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      LEFT JOIN pg_depend e ON e.objid = p.oid AND e.deptype = 'e'
      WHERE ${own} AND e.objid IS NULL
      ORDER BY 1
    `),
    triggers: await rows(sql`
      SELECT pg_get_triggerdef(t.oid) AS item FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${own} AND NOT t.tgisinternal
      ORDER BY 1
    `),
    types: await rows(sql`
      SELECT n.nspname || '.' || t.typname || ' ' || coalesce(string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder), '') AS item
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
      LEFT JOIN pg_enum e ON e.enumtypid = t.oid
      LEFT JOIN pg_depend d ON d.objid = t.oid AND d.deptype = 'e'
      WHERE ${own} AND t.typtype IN ('e', 'd') AND d.objid IS NULL
      GROUP BY n.nspname, t.typname
      ORDER BY 1
    `),
  };
}

// Some fifty schema changes against a database Docker may be emulating.
describe("the migrations", { timeout: 300_000 }, () => {
  let db: Kysely<Database>;

  beforeAll(async () => {
    db = createDatabase(await createIsolatedDatabase("migrations_round_trip"));
  });

  afterAll(async () => {
    await db.destroy();
  });

  it("each revert what it applied, all the way down, and applying them again gives the same schema", async () => {
    const migrator = createMigrator(db);
    const applied = (await migrator.getMigrations()).filter((migration) => migration.executedAt !== undefined);
    expect(applied.length).toBeGreaterThan(0);
    const latest = await schemaOf(db);

    // From the newest down: each one, reverted and applied again, leaves the schema as it was,
    // so its down undoes exactly what its up does. Then it is reverted for the next one.
    for (const migration of applied.toReversed()) {
      const before = await schemaOf(db);
      const down = await migrator.migrateDown();
      throwIfFailed(down);
      expect(down.results?.map((result) => result.migrationName)).toEqual([migration.name]);
      const up = await migrator.migrateUp();
      throwIfFailed(up);
      expect(await schemaOf(db), `${migration.name} reverted and applied again`).toEqual(before);
      throwIfFailed(await migrator.migrateDown());
    }

    // Nothing of the application is left but its schema bookkeeping.
    const empty = await schemaOf(db);
    expect(empty.columns).toEqual([]);
    expect(empty.functions).toEqual([]);
    expect(empty.types).toEqual([]);

    throwIfFailed(await migrator.migrateToLatest());
    expect(await schemaOf(db)).toEqual(latest);
  });

  it("revert all at once and apply again", async () => {
    // The bottom the test above reaches one step at a time.
    const migrator = createMigrator(db);
    throwIfFailed(await migrator.migrateTo(NO_MIGRATIONS));
    expect((await migrator.getMigrations()).every((migration) => migration.executedAt === undefined)).toBe(true);
    throwIfFailed(await migrator.migrateToLatest());
  });
});
