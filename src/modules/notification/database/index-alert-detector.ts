import { Injectable } from "@nestjs/common";
import { sql } from "kysely";
import { TransactionManager } from "../../../libs/db/transaction-manager.js";
import { JobQueue } from "../../../libs/jobs/job-queue.js";
import { type AlertSettings, detectAlerts, type RegionReading } from "../domain/index-alert-rule.js";

/** The queue that mails a checked snapshot's alerts, one job per snapshot. */
export const notificationDeliveryQueue = "notification-delivery";

/** The data of a job in `notificationDeliveryQueue`. */
export interface NotificationDeliveryJob {
  snapshotId: number;
}

/**
 * Its own advisory lock space, so that the checks of one phenomenon run one at a time without
 * ever taking the lock of its index: a check never holds up a computation.
 */
export const indexAlertLockSpace = 4_203_313;

/** What a check did: found alerts, found none, or found the snapshot already checked or gone. */
export type IndexAlertCheckOutcome = { alerts: number } | "already-checked" | "no-snapshot";

/**
 * The first step of a check (ADR 0029): detects which regions of a saved snapshot worsened,
 * records them and the state of each region in one transaction, and queues their mail.
 *
 * Reads the snapshot, phenomenon and partition tables directly, like the read side of other
 * modules, because the baseline is an aggregate over the index history best done in SQL.
 */
@Injectable()
export class IndexAlertDetector {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly jobs: JobQueue,
  ) {}

  private get db() {
    return this.transactions.connection;
  }

  check(phenomenonId: number, snapshotId: number): Promise<IndexAlertCheckOutcome> {
    return this.transactions.run(async () => {
      await sql`SELECT pg_advisory_xact_lock(${indexAlertLockSpace}::integer, ${phenomenonId}::integer)`.execute(this.db);
      const checked = await this.db.selectFrom("snapshot_alert_check").select("snapshot_id").where("snapshot_id", "=", snapshotId).executeTakeFirst();
      if (checked) {
        return "already-checked";
      }
      const snapshot = await this.db
        .selectFrom("phenomenon_index_snapshot")
        .select(["phenomenon_id", "computed_at", "partition_version", "weighting_key"])
        .where("id", "=", snapshotId)
        .executeTakeFirst();
      if (!snapshot) {
        return "no-snapshot";
      }
      await this.db.insertInto("snapshot_alert_check").values({ snapshot_id: snapshotId, phenomenon_id: snapshot.phenomenon_id, computed_at: snapshot.computed_at }).execute();

      const phenomenon = await this.db
        .selectFrom("phenomenon")
        .select(["status", "index_color_stops", "refresh_interval_minutes", "notification_threshold", "notification_window_minutes", "notification_floor_stop"])
        .where("id", "=", snapshot.phenomenon_id)
        .executeTakeFirstOrThrow();
      const stops = phenomenon.index_color_stops;
      const weightingKey = snapshot.weighting_key;
      // Checked, with nothing to tell: no settings, no stops to give a direction, or a snapshot
      // that records no weighting key and so has nothing comparable.
      if (
        phenomenon.status !== "published" ||
        phenomenon.notification_threshold === null ||
        phenomenon.notification_window_minutes === null ||
        stops === null ||
        weightingKey === null
      ) {
        return { alerts: 0 };
      }
      const settings: AlertSettings = {
        threshold: phenomenon.notification_threshold,
        windowMinutes: phenomenon.notification_window_minutes,
        ...(phenomenon.notification_floor_stop !== null && { floorStop: phenomenon.notification_floor_stop }),
      };

      const readings = await this.readings(snapshotId, { ...snapshot, weighting_key: weightingKey }, settings.windowMinutes, phenomenon.refresh_interval_minutes);
      const alerts = detectAlerts(readings, { settings, stops, computedAt: snapshot.computed_at });
      if (alerts.length === 0) {
        return { alerts: 0 };
      }

      await this.db
        .insertInto("snapshot_alert")
        .values(alerts.map((alert) => ({ snapshot_id: snapshotId, region_id: alert.regionId, previous_value: alert.previousValue, new_value: alert.newValue })))
        .execute();
      const state = alerts.map((alert) => ({
        phenomenon_id: snapshot.phenomenon_id,
        region_id: alert.regionId,
        partition_version: snapshot.partition_version,
        weighting_key: weightingKey,
        notified_value: alert.newValue,
        notified_at: snapshot.computed_at,
      }));
      await this.db
        .insertInto("region_alert_state")
        .values(state)
        .onConflict((conflict) =>
          conflict.columns(["phenomenon_id", "region_id"]).doUpdateSet((eb) => ({
            partition_version: eb.ref("excluded.partition_version"),
            weighting_key: eb.ref("excluded.weighting_key"),
            notified_value: eb.ref("excluded.notified_value"),
            notified_at: eb.ref("excluded.notified_at"),
          })),
        )
        .execute();
      const job: NotificationDeliveryJob = { snapshotId };
      await this.jobs.send(notificationDeliveryQueue, job, { singletonKey: String(snapshotId) });
      return { alerts: alerts.length };
    });
  }

  /**
   * Each region with an index in the snapshot that also had one in its baseline, with the lowest
   * and highest of those, and its state when that was recorded under the same partition version
   * and weighting key.
   *
   * The baseline is the comparable snapshots within the window before it, plus the last one
   * before it when that is at most one refresh interval older than the window (ADR 0034): a
   * computation never finishes exactly on schedule, so with a window equal to the interval the
   * previous one is often a fraction of a second outside it.
   */
  private async readings(
    snapshotId: number,
    snapshot: { phenomenon_id: number; computed_at: Date; partition_version: number; weighting_key: string },
    windowMinutes: number,
    refreshIntervalMinutes: number,
  ): Promise<RegionReading[]> {
    const { rows } = await sql<{
      region_id: number;
      new_value: number;
      lowest: number;
      highest: number;
      notified_value: number | null;
      notified_at: Date | null;
    }>`
      WITH fresh AS (
        SELECT u.region_id, u.value
        FROM phenomenon_index_snapshot AS s, unnest(s.region_ids, s.index_values) AS u(region_id, value)
        WHERE s.id = ${snapshotId} AND u.value IS NOT NULL
      ),
      comparable AS (
        SELECT s.id, s.computed_at
        FROM phenomenon_index_snapshot AS s
        WHERE s.phenomenon_id = ${snapshot.phenomenon_id}
          AND s.id <> ${snapshotId}
          AND s.partition_version = ${snapshot.partition_version}
          AND s.weighting_key = ${snapshot.weighting_key}
          AND s.computed_at >= ${snapshot.computed_at}::timestamptz - make_interval(mins => ${windowMinutes + refreshIntervalMinutes})
          AND s.computed_at < ${snapshot.computed_at}::timestamptz
      ),
      baseline_snapshot AS (
        SELECT id FROM comparable WHERE computed_at >= ${snapshot.computed_at}::timestamptz - make_interval(mins => ${windowMinutes})
        UNION
        (SELECT id FROM comparable ORDER BY computed_at DESC, id DESC LIMIT 1)
      ),
      baseline AS (
        SELECT u.region_id, min(u.value) AS lowest, max(u.value) AS highest
        FROM phenomenon_index_snapshot AS s
        JOIN baseline_snapshot USING (id),
        unnest(s.region_ids, s.index_values) AS u(region_id, value)
        WHERE u.value IS NOT NULL
        GROUP BY u.region_id
      )
      SELECT fresh.region_id, fresh.value AS new_value, baseline.lowest, baseline.highest, state.notified_value, state.notified_at
      FROM fresh
      JOIN baseline ON baseline.region_id = fresh.region_id
      LEFT JOIN region_alert_state AS state
        ON state.phenomenon_id = ${snapshot.phenomenon_id}
        AND state.region_id = fresh.region_id
        AND state.partition_version = ${snapshot.partition_version}
        AND state.weighting_key = ${snapshot.weighting_key}
      ORDER BY fresh.region_id
    `.execute(this.db);
    return rows.map((row) => ({
      regionId: row.region_id,
      newValue: row.new_value,
      lowest: row.lowest,
      highest: row.highest,
      ...(row.notified_value !== null && row.notified_at !== null && { state: { notifiedValue: row.notified_value, notifiedAt: row.notified_at } }),
    }));
  }
}
