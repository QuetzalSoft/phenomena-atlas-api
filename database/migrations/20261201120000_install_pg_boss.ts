import { readFile } from "node:fs/promises";
import { type Kysely, sql } from "kysely";

// Installs pg-boss 12.40.0 (its schema version 48) in the `pgboss` schema. See ADR 0018 in the
// system repository: pg-boss starts with `migrate: false`, so its schema changes only here.
//
// The SQL is the output of `getConstructionPlans("pgboss")` for that version, frozen in a file so
// this migration installs the same schema for as long as it exists. A pg-boss upgrade that
// changes its schema version adds a new migration with `getMigrationPlans`, frozen the same way.
const installPlan = new URL("../pg-boss/12.40.0-install.sql", import.meta.url);

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql.raw(withoutTransaction(await readFile(installPlan, "utf8"))).execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP SCHEMA pgboss CASCADE`.execute(db);
}

/**
 * The plan without its own BEGIN and COMMIT: Kysely already runs every migration in a
 * transaction, and a COMMIT inside it would end that transaction early.
 */
function withoutTransaction(plan: string): string {
  const trimmed = plan.trim();
  if (!trimmed.startsWith("BEGIN;") || !trimmed.endsWith("COMMIT;")) {
    throw new Error("The pg-boss plan is not wrapped in BEGIN and COMMIT as expected.");
  }
  return trimmed.slice("BEGIN;".length, -"COMMIT;".length);
}
