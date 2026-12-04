import { type Kysely, sql } from "kysely";

// When the subscribers of a phenomenon are told that a region's index worsened. See
// docs/adr/0029-index-worsening-notifications.md in the system repository.
//
// Columns rather than one JSON value, like the index smoothing, so that the database checks each
// range and how the settings fit the refresh interval and the color stops, and the check that
// reads them after each computation can use them in SQL as they are.
export async function up(db: Kysely<unknown>): Promise<void> {
  // NULL, all three: nobody is told, which every phenomenon already saved keeps.
  await db.schema
    .alterTable("phenomenon")
    .addColumn("notification_threshold", "double precision", (column) =>
      // NaN sorts above every number in PostgreSQL, so `> 0` alone would let it through.
      column.check(sql`notification_threshold > 0 AND notification_threshold NOT IN ('NaN', 'Infinity')`),
    )
    .addColumn("notification_window_minutes", "integer", (column) => column.check(sql`notification_window_minutes BETWEEN 5 AND 10080`))
    // NULL with a threshold: a worsening is notified at any value.
    .addColumn("notification_floor_stop", "integer", (column) => column.check(sql`notification_floor_stop BETWEEN 0 AND 6`))
    .execute();
  await db.schema
    .alterTable("phenomenon")
    .addCheckConstraint(
      "phenomenon_notifications_whole",
      sql`(notification_threshold IS NULL) = (notification_window_minutes IS NULL) AND (notification_floor_stop IS NULL OR notification_threshold IS NOT NULL)`,
    )
    .execute();
  // The rules the API refuses with notification_window_too_short and invalid_notification_floor.
  await db.schema
    .alterTable("phenomenon")
    .addCheckConstraint("phenomenon_notification_window_covers_interval", sql`notification_window_minutes >= refresh_interval_minutes`)
    .execute();
  await db.schema
    .alterTable("phenomenon")
    .addCheckConstraint(
      "phenomenon_notification_floor_is_a_stop",
      sql`notification_floor_stop IS NULL OR notification_floor_stop < coalesce(cardinality(index_color_stops), 0)`,
    )
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("phenomenon").dropConstraint("phenomenon_notification_floor_is_a_stop").execute();
  await db.schema.alterTable("phenomenon").dropConstraint("phenomenon_notification_window_covers_interval").execute();
  await db.schema.alterTable("phenomenon").dropConstraint("phenomenon_notifications_whole").execute();
  await db.schema
    .alterTable("phenomenon")
    .dropColumn("notification_floor_stop")
    .dropColumn("notification_window_minutes")
    .dropColumn("notification_threshold")
    .execute();
}
