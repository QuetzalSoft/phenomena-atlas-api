import { Logger } from "@nestjs/common";
import { type ColumnType, type Generated, Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";

/**
 * Every table the API reads or writes, keyed by table name. A module adds its tables here,
 * written by hand to match the migration that creates them.
 */
export interface Database {
  account: AccountTable;
  category: CategoryTable;
  incident_report: IncidentReportTable;
  incident_report_load: IncidentReportLoadTable;
  municipality: MunicipalityTable;
  notification_delivery: NotificationDeliveryTable;
  notification_delivery_region: NotificationDeliveryRegionTable;
  notification_subscription: NotificationSubscriptionTable;
  notification_subscription_region: NotificationSubscriptionRegionTable;
  partition_version: PartitionVersionTable;
  phenomenon: PhenomenonTable;
  phenomenon_index: PhenomenonIndexTable;
  phenomenon_index_computation: PhenomenonIndexComputationTable;
  phenomenon_index_rebuild_request: PhenomenonIndexRebuildRequestTable;
  phenomenon_index_snapshot: PhenomenonIndexSnapshotTable;
  region_alert_state: RegionAlertStateTable;
  region: RegionTable;
  region_state: RegionStateTable;
  snapshot_alert: SnapshotAlertTable;
  snapshot_alert_check: SnapshotAlertCheckTable;
}

/**
 * A PostGIS geometry column. Reads go through ST_AsGeoJSON and writes through
 * ST_GeomFromGeoJSON in the `sql` template, so the raw column is never selected.
 */
export type GeometryColumn = ColumnType<never, unknown, unknown>;

/** See database/migrations/20261111210000_create_region_partition.ts. */
export interface MunicipalityTable {
  code: string;
  name: string;
  geometry: GeometryColumn;
}

export interface PartitionVersionTable {
  number: number;
  created_at: ColumnType<Date, never, never>;
  author_account_id: string | null;
}

export interface RegionTable {
  id: ColumnType<number, never, never>;
  municipality_code: string;
  created_in: number;
  retired_in: number | null;
}

export interface RegionStateTable {
  region_id: number;
  valid_from: number;
  valid_to: number | null;
  name: string;
  population: number;
  geometry: GeometryColumn;
}

/** See database/migrations/20261202130000_create_category.ts. */
export interface CategoryTable {
  id: ColumnType<number, never, never>;
  name: string;
  /** The name as names are compared. See categoryNameKey. */
  name_key: string;
  description: string;
  created_at: ColumnType<Date, never, never>;
  updated_at: ColumnType<Date, never, Date | string>;
}

/**
 * See database/migrations/20261115120000_create_phenomenon.ts,
 * 20261124120000_add_phenomenon_refresh_interval.ts, 20261202130000_create_category.ts,
 * 20261203120000_add_phenomenon_index_smoothing.ts and
 * 20261208120000_add_phenomenon_notification_settings.ts.
 */
export interface PhenomenonTable {
  id: ColumnType<number, never, never>;
  name: string;
  description: string;
  status: ColumnType<"draft" | "published" | "archived", "draft" | "published" | "archived" | undefined>;
  /** JSON as the domain's Characteristic[] and WeightingExpression; the API checked it on the way in. */
  characteristics: ColumnType<unknown, string, string>;
  weighting_function: ColumnType<unknown, string, string>;
  revision: ColumnType<number, number | undefined, number>;
  /** No default in the database: a new phenomenon's 60 comes from the domain. */
  refresh_interval_minutes: ColumnType<number, number, number | undefined>;
  /** NULL only for a draft, or a phenomenon saved before categories existed. */
  category_id: ColumnType<number | null, number | null | undefined, number | null>;
  /** NULL, with index_rest_value: the index is not smoothed. */
  index_half_life_minutes: ColumnType<number | null, number | null | undefined, number | null | undefined>;
  /** NULL exactly when index_half_life_minutes is. */
  index_rest_value: ColumnType<number | null, number | null | undefined, number | null | undefined>;
  /** NULL only for a draft, or a phenomenon saved before color stops existed. */
  index_color_stops: ColumnType<number[] | null, number[] | null | undefined, number[] | null | undefined>;
  /** NULL, with notification_window_minutes: nobody is told that a region worsened. */
  notification_threshold: ColumnType<number | null, number | null | undefined, number | null | undefined>;
  /** NULL exactly when notification_threshold is. */
  notification_window_minutes: ColumnType<number | null, number | null | undefined, number | null | undefined>;
  /** NULL when there are no notifications, or when they have no floor. */
  notification_floor_stop: ColumnType<number | null, number | null | undefined, number | null | undefined>;
  /** JSON as the domain's FormalComplaint; the API checked it on the way in. See 20261217120000_add_phenomenon_formal_complaint.ts. */
  formal_complaint: ColumnType<unknown, string | undefined, string | undefined>;
  /** The revision of the last change that can change the map: any but one to the formal complaint alone. */
  map_revision: ColumnType<number, number | undefined, number | undefined>;
  /** When map_revision last moved. Where the index history starts, with the partition. */
  map_changed_at: ColumnType<Date, never, Date | string | undefined>;
  created_at: ColumnType<Date, never, never>;
  updated_at: ColumnType<Date, never, Date | string>;
}

/**
 * See database/migrations/20261124130000_create_phenomenon_index.ts and
 * 20261203120000_add_phenomenon_index_smoothing.ts.
 */
export interface PhenomenonIndexComputationTable {
  phenomenon_id: number;
  /** When the computation started. Written as now(), the start of its transaction. */
  computed_at: ColumnType<Date, Date | string, Date | string>;
  phenomenon_revision: number;
  partition_version: number;
  /** The greatest id among the phenomenon's reports it read; NULL when there were none, or before ADR 0021. */
  last_report_id: ColumnType<number | null, number | null | undefined, number | null | undefined>;
  /** What it read of the weighting function and characteristics, hashed; NULL before ADR 0021. */
  weighting_key: ColumnType<string | null, string | null | undefined, string | null | undefined>;
}

export interface PhenomenonIndexTable {
  phenomenon_id: number;
  region_id: number;
  /** NULL when the region has no index, which is not the same as 0. */
  value: number | null;
}

/** One saved computation. See database/migrations/20261205120000_create_phenomenon_index_snapshot.ts. */
export interface PhenomenonIndexSnapshotTable {
  id: ColumnType<number, never, never>;
  phenomenon_id: number;
  computed_at: ColumnType<Date, Date | string, Date | string>;
  phenomenon_revision: number;
  partition_version: number;
  /** Sorted, and aligned with `index_values`. */
  region_ids: number[];
  /** NULL where the region had no index. */
  index_values: (number | null)[];
  /** True for one a rebuild of the history wrote (ADR 0032), false for one computed live. */
  rebuilt: ColumnType<boolean, boolean | undefined, boolean>;
  /** What the computation used (ADR 0029). NULL in snapshots saved before, which are never a baseline. */
  weighting_key: ColumnType<string | null, string | null | undefined, never>;
}

/**
 * The per-region state the glossary calls an index alert: the value and time a region was last
 * notified at, and what they were computed under. See
 * database/migrations/20261216120000_create_index_alerts.ts.
 */
export interface RegionAlertStateTable {
  phenomenon_id: number;
  region_id: number;
  partition_version: number;
  weighting_key: string;
  notified_value: number;
  notified_at: Date;
}

/** A snapshot whose alerts were detected, whether there were any. */
export interface SnapshotAlertCheckTable {
  snapshot_id: number;
  phenomenon_id: number;
  computed_at: Date;
  checked_at: ColumnType<Date, never, never>;
}

/** One region found worse in one snapshot, with its baseline. */
export interface SnapshotAlertTable {
  snapshot_id: number;
  region_id: number;
  previous_value: number;
  new_value: number;
}

/** One mail to one account about one snapshot; history once `sent_at` is set. */
export interface NotificationDeliveryTable {
  id: ColumnType<number, never, never>;
  account_id: string;
  phenomenon_id: number;
  snapshot_id: number;
  computed_at: Date;
  reserved_at: ColumnType<Date, never, never>;
  sent_at: ColumnType<Date | null, never, Date | string>;
}

/** A region a mail listed, at its position, the worst first. */
export interface NotificationDeliveryRegionTable {
  delivery_id: number;
  position: number;
  region_id: number;
  previous_value: number;
  new_value: number;
}

/**
 * A rebuild of a phenomenon's index history that waits or runs. See
 * database/migrations/20261213120000_create_phenomenon_index_rebuild_request.ts.
 */
export interface PhenomenonIndexRebuildRequestTable {
  phenomenon_id: number;
  /** The first day it covers. `pg` turns a date into a JavaScript Date, so read it as `from_date::text`. */
  from_date: ColumnType<never, string, string>;
  requested_at: ColumnType<Date, never, Date | string>;
  /** NULL while it waits. */
  started_at: ColumnType<Date | null, never, Date | string | null>;
}

/** See database/migrations/20261116120000_create_incident_report.ts. */
export interface IncidentReportTable {
  id: ColumnType<number, never, never>;
  phenomenon_id: number;
  region_id: number;
  author_account_id: string;
  /**
   * `pg` turns a date into a JavaScript Date at local midnight, which can shift the day. Read
   * it as text with `occurred_on::text`, so the raw column is never selected.
   */
  occurred_on: ColumnType<never, string, never>;
  description: string | null;
  /** JSON as Record<string, number | boolean | string>; the API checked it on the way in. */
  characteristic_values: ColumnType<unknown, string, never>;
  /** The bulk load that stored the report; NULL for one filed on its own. */
  load_id: ColumnType<number | null, number | null | undefined, never>;
  created_at: ColumnType<Date, never, never>;
}

/** See database/migrations/20261212120000_create_incident_report_load.ts. */
export interface IncidentReportLoadTable {
  id: ColumnType<number, never, never>;
  phenomenon_id: number;
  account_id: string;
  file_hash: string;
  report_count: number;
  created_at: ColumnType<Date, never, never>;
}

/** See database/migrations/20261211120000_create_notification_subscription.ts. */
export interface NotificationSubscriptionTable {
  id: ColumnType<number, never, never>;
  account_id: string;
  phenomenon_id: number;
  /** False: the regions are the rows of notification_subscription_region. */
  all_regions: boolean;
  /** Signed with the id into the unsubscribe token; never changes. */
  nonce: ColumnType<string, string, never>;
  created_at: ColumnType<Date, never, never>;
  updated_at: ColumnType<Date, never, Date | string>;
}

/** The chosen regions of a subscription that does not follow them all. */
export interface NotificationSubscriptionRegionTable {
  subscription_id: number;
  region_id: number;
}

/** See database/migrations/20261111190000_create_account.ts. */
export interface AccountTable {
  id: Generated<string>;
  subject: string;
  username: string | null;
  name: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  role: ColumnType<"user" | "analyst" | "admin", "user" | "analyst" | "admin" | undefined>;
  /** The language the owner prefers. See 20261207120000_add_account_locale.ts. */
  locale: ColumnType<"es" | "en", "es" | "en" | undefined, "es" | "en">;
  created_at: ColumnType<Date, never, never>;
  /** When the details were last edited through the API. See 20261120190000_add_account_profile_edits.ts. */
  profile_updated_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
}

/** Injection token for the `Kysely<Database>` instance. */
export const DATABASE = Symbol("DATABASE");

const logger = new Logger("Database");

export function createDatabase(url: string): Kysely<Database> {
  const pool = new Pool({ connectionString: url });
  // An idle client that loses its connection emits an error on the pool, and an unhandled
  // error event ends the process. The pool discards that client and opens a new one when needed.
  pool.on("error", (error) => {
    logger.error(`Idle database client failed: ${error.message}`);
  });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
