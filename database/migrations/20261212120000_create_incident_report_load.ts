import { type Kysely, sql } from "kysely";

// Bulk loads of incident reports. See docs/adr/0031-bulk-load-of-incident-reports.md in the
// system repository: a file is loaded whole or not at all, and the same file is never loaded
// twice into one phenomenon.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("incident_report_load")
    .addColumn("id", "integer", (column) => column.primaryKey().generatedAlwaysAsIdentity())
    .addColumn("phenomenon_id", "integer", (column) => column.notNull().references("phenomenon.id"))
    .addColumn("account_id", "uuid", (column) => column.notNull().references("account.id"))
    // SHA-256 of the file's bytes, in hex. Loading the same file again is refused.
    .addColumn("file_hash", "text", (column) => column.notNull())
    .addColumn("report_count", "integer", (column) => column.notNull().check(sql`report_count > 0`))
    .addColumn("created_at", "timestamptz", (column) => column.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint("incident_report_load_file_unique", ["phenomenon_id", "file_hash"])
    .execute();

  // NULL for a report filed one by one.
  await db.schema
    .alterTable("incident_report")
    .addColumn("load_id", "integer", (column) => column.references("incident_report_load.id"))
    .execute();
  await db.schema.createIndex("incident_report_load_idx").on("incident_report").column("load_id").where(sql.ref("load_id"), "is not", null).execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropIndex("incident_report_load_idx").execute();
  await db.schema.alterTable("incident_report").dropColumn("load_id").execute();
  await db.schema.dropTable("incident_report_load").execute();
}
