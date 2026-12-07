import { type Kysely, sql } from "kysely";

// Telling subscribers by mail when a phenomenon's index worsens in a region. See
// docs/adr/0029-index-worsening-notifications.md in the system repository.
//
// Two words are kept apart: the per-region state the glossary calls an "index alert" is
// region_alert_state, and one region found worse in one snapshot is a snapshot_alert.
export async function up(db: Kysely<unknown>): Promise<void> {
  // What the computation used, so that only comparable snapshots are compared. NULL in every
  // snapshot saved before, which is never a baseline.
  await db.schema.alterTable("phenomenon_index_snapshot").addColumn("weighting_key", "text").execute();

  // Per phenomenon and region, the value and time it was last notified at, and what that value
  // was computed under: a state recorded under another partition version or weighting key counts
  // as none. A rebuild leaves it alone.
  await db.schema
    .createTable("region_alert_state")
    .addColumn("phenomenon_id", "integer", (column) => column.notNull().references("phenomenon.id").onDelete("cascade"))
    // Region ids are never reused, so a retired region's state is simply never read again.
    .addColumn("region_id", "integer", (column) => column.notNull().references("region.id"))
    .addColumn("partition_version", "integer", (column) => column.notNull())
    .addColumn("weighting_key", "text", (column) => column.notNull())
    .addColumn("notified_value", "double precision", (column) => column.notNull())
    // The notified snapshot's computed_at, so a window is measured between computations.
    .addColumn("notified_at", "timestamptz", (column) => column.notNull())
    .addPrimaryKeyConstraint("region_alert_state_pkey", ["phenomenon_id", "region_id"])
    .execute();

  // One row per snapshot checked, alerts or not, so a retried check never detects twice. It keeps
  // what the history needs of the snapshot, which ADR 0023 may thin away.
  await db.schema
    .createTable("snapshot_alert_check")
    .addColumn("snapshot_id", "integer", (column) => column.primaryKey())
    .addColumn("phenomenon_id", "integer", (column) => column.notNull().references("phenomenon.id").onDelete("cascade"))
    .addColumn("computed_at", "timestamptz", (column) => column.notNull())
    .addColumn("checked_at", "timestamptz", (column) => column.notNull().defaultTo(sql`now()`))
    .execute();

  // One region found worse in one snapshot, with the baseline it met the rule against.
  await db.schema
    .createTable("snapshot_alert")
    .addColumn("snapshot_id", "integer", (column) => column.notNull().references("snapshot_alert_check.snapshot_id").onDelete("cascade"))
    .addColumn("region_id", "integer", (column) => column.notNull().references("region.id"))
    .addColumn("previous_value", "double precision", (column) => column.notNull())
    .addColumn("new_value", "double precision", (column) => column.notNull())
    .addPrimaryKeyConstraint("snapshot_alert_pkey", ["snapshot_id", "region_id"])
    .execute();

  // One mail to one account about one snapshot. The row is taken before the mail goes, so two
  // sends never mail the account twice, and sent_at is set once the SMTP server accepts it: only
  // rows with sent_at are the account's notification history. A refused mail deletes its row.
  await db.schema
    .createTable("notification_delivery")
    .addColumn("id", "integer", (column) => column.primaryKey().generatedAlwaysAsIdentity())
    // Deleting an account deletes its notification history.
    .addColumn("account_id", "uuid", (column) => column.notNull().references("account.id").onDelete("cascade"))
    .addColumn("phenomenon_id", "integer", (column) => column.notNull().references("phenomenon.id").onDelete("cascade"))
    // Not a foreign key: the history outlives a snapshot that ADR 0023 thins away.
    .addColumn("snapshot_id", "integer", (column) => column.notNull())
    .addColumn("computed_at", "timestamptz", (column) => column.notNull())
    // When the row was taken; what the daily mail limit counts.
    .addColumn("reserved_at", "timestamptz", (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn("sent_at", "timestamptz")
    .addUniqueConstraint("notification_delivery_account_snapshot_key", ["account_id", "snapshot_id"])
    .execute();
  // listMyNotifications, newest first, page by page.
  await db.schema
    .createIndex("notification_delivery_account_sent_idx")
    .on("notification_delivery")
    .expression(sql`account_id, sent_at DESC, id DESC`)
    .where(sql.ref("sent_at"), "is not", null)
    .execute();
  // The daily mail limit.
  await db.schema.createIndex("notification_delivery_reserved_idx").on("notification_delivery").column("reserved_at").execute();

  // The regions a mail listed, in its order, the worst first.
  await db.schema
    .createTable("notification_delivery_region")
    .addColumn("delivery_id", "integer", (column) => column.notNull().references("notification_delivery.id").onDelete("cascade"))
    .addColumn("position", "integer", (column) => column.notNull().check(sql`position BETWEEN 0 AND 9`))
    .addColumn("region_id", "integer", (column) => column.notNull().references("region.id"))
    .addColumn("previous_value", "double precision", (column) => column.notNull())
    .addColumn("new_value", "double precision", (column) => column.notNull())
    .addPrimaryKeyConstraint("notification_delivery_region_pkey", ["delivery_id", "position"])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("notification_delivery_region").execute();
  await db.schema.dropTable("notification_delivery").execute();
  await db.schema.dropTable("snapshot_alert").execute();
  await db.schema.dropTable("snapshot_alert_check").execute();
  await db.schema.dropTable("region_alert_state").execute();
  await db.schema.alterTable("phenomenon_index_snapshot").dropColumn("weighting_key").execute();
}
