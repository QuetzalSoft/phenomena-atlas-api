import { type Kysely, sql } from "kysely";

// What a person filing a report is told about making a formal complaint, and the revision and
// time of the phenomenon's last change of anything else, which its index and index history
// follow. See docs/adr/0030-formal-complaint.md in the system repository.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable("phenomenon")
    .addColumn("formal_complaint", "jsonb", (column) =>
      column
        .notNull()
        .defaultTo(sql`'{"message": "", "contacts": []}'::jsonb`)
        .check(sql`jsonb_typeof(formal_complaint) = 'object'`),
    )
    .addColumn("map_revision", "integer", (column) => column.notNull().defaultTo(1))
    .addColumn("map_changed_at", "timestamptz", (column) => column.notNull().defaultTo(sql`now()`))
    .execute();
  // Until now every change counted.
  await sql`UPDATE phenomenon SET map_revision = revision, map_changed_at = updated_at`.execute(db);
  await sql`ALTER TABLE phenomenon ADD CONSTRAINT phenomenon_map_revision_check CHECK (map_revision BETWEEN 1 AND revision)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("phenomenon").dropConstraint("phenomenon_map_revision_check").execute();
  await db.schema.alterTable("phenomenon").dropColumn("formal_complaint").dropColumn("map_revision").dropColumn("map_changed_at").execute();
}
