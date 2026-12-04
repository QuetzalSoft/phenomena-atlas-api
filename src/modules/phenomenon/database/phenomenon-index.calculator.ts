import { Injectable } from "@nestjs/common";
import { type RawBuilder, sql } from "kysely";
import { TransactionManager } from "../../../libs/db/transaction-manager.js";
import type { Characteristic } from "../domain/characteristic.js";
import type { WeightingExpression } from "../domain/weighting-expression.js";
import type { IndexComputationOutcome, PhenomenonIndexCalculatorPort } from "./phenomenon-index.calculator.port.js";
import { weightingKey, weightingSql } from "./weighting-expression.sql.js";

/**
 * The first half of the two-integer advisory lock that guards one phenomenon's index; the
 * second half is the phenomenon's id. Any number: it only needs to be the same everywhere.
 * The two-integer form never collides with the partition's one-integer lock.
 */
export const phenomenonIndexLockSpace = 4_203_312;

/**
 * Recomputes a phenomenon's index and stores it as its last computation, saving a copy in the
 * index history. See ADR 0016, ADR 0021, ADR 0023 and ADR 0024 in the system repository.
 *
 * Reads the incident report and region tables directly, in one read-only query: an explicit
 * exception to the rule that modules reach each other only through events or a facade,
 * because ADR 0012 requires evaluating the weighting function in SQL.
 */
@Injectable()
export class PhenomenonIndexCalculator implements PhenomenonIndexCalculatorPort {
  constructor(private readonly transactions: TransactionManager) {}

  private get db() {
    return this.transactions.connection;
  }

  /**
   * The published phenomena whose index is missing or was computed from another revision or
   * partition version, by id. None while there is no partition, as there is no map to compute.
   * A safety net: every change that outdates an index also queues its computation.
   */
  async findOutdated(): Promise<number[]> {
    const { rows } = await sql<{ id: number }>`
      SELECT phenomenon.id
      FROM phenomenon
      LEFT JOIN phenomenon_index_computation AS computation ON computation.phenomenon_id = phenomenon.id
      WHERE phenomenon.status = 'published'
        AND EXISTS (SELECT 1 FROM partition_version)
        AND (
          computation.phenomenon_id IS NULL
          OR computation.phenomenon_revision <> phenomenon.map_revision
          OR computation.partition_version <> (SELECT max(number) FROM partition_version)
        )
      ORDER BY phenomenon.id
    `.execute(this.db);
    return rows.map((row) => row.id);
  }

  /**
   * Replaces the phenomenon's index with a new computation over the current partition, in
   * the open transaction or in one of its own. Readers see the previous computation complete
   * until it commits, and a failure leaves the previous one in place.
   *
   * A smoothed phenomenon (ADR 0021, ADR 0024) blends the values computed from the reports
   * filed since its previous computation with the previous values, keeping half of them per
   * half-life elapsed, as long as that computation used the same partition version and
   * weighting key; otherwise, and when it is not smoothed, the values are computed from every
   * report. A smoothed phenomenon whose revision changed in a
   * way that leaves both alone only records the new revision, so that renaming it does not
   * move its map.
   *
   * Waits for a computation of the same phenomenon that is under way, so that it computes from
   * whatever that one could not see, and for any report of it being filed, so that no report
   * is missed. A phenomenon that is not published is left alone, and so is every phenomenon
   * while there is no partition: with no regions there is no map to compute.
   */
  recompute(phenomenonId: number): Promise<IndexComputationOutcome> {
    return this.transactions.run(async () => {
      await sql`SELECT pg_advisory_xact_lock(${phenomenonIndexLockSpace}::integer, ${phenomenonId}::integer)`.execute(this.db);

      // Not locked for share, so that an admin's change is never held up by a computation. One
      // that commits meanwhile queues another computation, which waits for this one.
      const phenomenon = await this.db
        .selectFrom("phenomenon")
        // The map revision: a change to the formal complaint alone needs no computation (ADR 0030).
        .select(["status", "map_revision as revision", "characteristics", "weighting_function", "index_half_life_minutes", "index_rest_value"])
        .where("id", "=", phenomenonId)
        .executeTakeFirst();
      if (phenomenon?.status !== "published") {
        return "skipped";
      }

      // The partition's lock is not taken, so a partition saved between this read and the
      // insert below leaves the computation recording the version before the one it used. It
      // corrects itself: saving the partition queues another computation of every published
      // phenomenon, which waits for this one.
      const { version } = await this.db
        .selectFrom("partition_version")
        .select((eb) => eb.fn.max("number").as("version"))
        .executeTakeFirstOrThrow();
      if (version === null) {
        return "skipped";
      }

      // Only ever written from a checked domain definition.
      const weightingFunction = phenomenon.weighting_function as WeightingExpression;
      const characteristics = phenomenon.characteristics as Characteristic[];
      const key = weightingKey(weightingFunction, characteristics);
      const smoothing =
        phenomenon.index_half_life_minutes === null || phenomenon.index_rest_value === null
          ? undefined
          : { halfLifeMinutes: phenomenon.index_half_life_minutes, restValue: phenomenon.index_rest_value };

      const previous = await this.db
        .selectFrom("phenomenon_index_computation")
        .select(["computed_at", "phenomenon_revision", "partition_version", "last_report_id", "weighting_key"])
        .where("phenomenon_id", "=", phenomenonId)
        .executeTakeFirst();
      // A computation made before ADR 0021 has no key, so it is never continued.
      const continued = smoothing !== undefined && previous?.weighting_key === key && previous.partition_version === version ? previous : undefined;

      if (continued && continued.phenomenon_revision !== phenomenon.revision) {
        await this.db
          .updateTable("phenomenon_index_computation")
          .set({ phenomenon_revision: phenomenon.revision })
          .where("phenomenon_id", "=", phenomenonId)
          .execute();
        return "recorded";
      }

      // Filing a report takes this lock in shared mode, so none is being inserted now, and any
      // filed after this one commits gets a greater id. The values below read up to this id,
      // so that the next smoothed computation starts exactly where this one stops.
      const { lastReportId } = await this.db
        .selectFrom("incident_report")
        .select((eb) => eb.fn.max("id").as("lastReportId"))
        .where("phenomenon_id", "=", phenomenonId)
        .executeTakeFirstOrThrow();

      // Before the values, which reference it. now() is when the transaction started.
      const computation = {
        computed_at: sql<Date>`now()`,
        phenomenon_revision: phenomenon.revision,
        partition_version: version,
        last_report_id: lastReportId,
        weighting_key: key,
      };
      await this.db
        .insertInto("phenomenon_index_computation")
        .values({ phenomenon_id: phenomenonId, ...computation })
        .onConflict((conflict) => conflict.column("phenomenon_id").doUpdateSet(computation))
        .execute();

      const value = weightingSql(weightingFunction, characteristics, { report: "report", regionState: "current_region" });
      const values = valuesSql(phenomenonId, value, { after: continued?.last_report_id ?? null, upTo: lastReportId });

      if (!continued || smoothing === undefined) {
        await this.db.deleteFrom("phenomenon_index").where("phenomenon_id", "=", phenomenonId).execute();
        await sql`
          INSERT INTO phenomenon_index (phenomenon_id, region_id, value)
          SELECT ${phenomenonId}::integer, computed.region_id, computed.value FROM (${values}) AS computed
        `.execute(this.db);
        await this.saveSnapshot(phenomenonId);
        return "computed";
      }

      // The share of the previous index each region keeps: half per half-life since the
      // previous computation, measured with the database's clock, as computed_at is.
      const kept = sql<number>`power(0.5::double precision, greatest(0, extract(epoch FROM now() - ${continued.computed_at}::timestamptz)) / ${smoothing.halfLifeMinutes * 60}::double precision)`;
      // The partition version is the previous computation's, so every current region already
      // has a row. An undefined new value is taken as the rest value; a region with no
      // previous value takes the new one, and one with neither stays without index.
      await sql`
        UPDATE phenomenon_index
        SET value = CASE
          WHEN phenomenon_index.value IS NULL THEN computed.value
          ELSE (1 - kept.share) * coalesce(computed.value, ${smoothing.restValue}::double precision) + kept.share * phenomenon_index.value
        END
        FROM (${values}) AS computed, (SELECT ${kept} AS share) AS kept
        WHERE phenomenon_index.phenomenon_id = ${phenomenonId} AND phenomenon_index.region_id = computed.region_id
      `.execute(this.db);
      await this.saveSnapshot(phenomenonId);
      return "computed";
    });
  }

  /** Copies the computation just written, values included, into the index history (ADR 0023). */
  private async saveSnapshot(phenomenonId: number): Promise<void> {
    await sql`
      INSERT INTO phenomenon_index_snapshot (phenomenon_id, computed_at, phenomenon_revision, partition_version, region_ids, index_values)
      SELECT
        computation.phenomenon_id, computation.computed_at, computation.phenomenon_revision, computation.partition_version,
        coalesce(array_agg(phenomenon_index.region_id ORDER BY phenomenon_index.region_id) FILTER (WHERE phenomenon_index.region_id IS NOT NULL), '{}'),
        coalesce(array_agg(phenomenon_index.value ORDER BY phenomenon_index.region_id) FILTER (WHERE phenomenon_index.region_id IS NOT NULL), '{}')
      FROM phenomenon_index_computation AS computation
      LEFT JOIN phenomenon_index ON phenomenon_index.phenomenon_id = computation.phenomenon_id
      WHERE computation.phenomenon_id = ${phenomenonId}
      GROUP BY computation.phenomenon_id
    `.execute(this.db);
  }
}

/**
 * One row per region of the current partition, with the weighting function's value over the
 * phenomenon's reports whose id is greater than `after`, every one when it is null, and at most
 * `upTo`. A region without reports still gets its row.
 */
function valuesSql(
  phenomenonId: number,
  value: RawBuilder<number | null>,
  { after, upTo }: { after: number | null; upTo: number | null },
): RawBuilder<{ region_id: number; value: number | null }> {
  // With no report at all, nothing is read: count and sum are 0, the rest undefined.
  const read = upTo === null ? sql`false` : sql`incident_report.id <= ${upTo}${after === null ? sql`` : sql` AND incident_report.id > ${after}`}`;
  return sql`
    WITH current_region AS (
      SELECT region_id, population, geometry FROM region_state WHERE valid_to IS NULL
    ),
    -- Retired regions that hold reports of this phenomenon: each is mapped once, not once
    -- per report.
    retired_region AS (
      SELECT DISTINCT incident_report.region_id
      FROM incident_report
      JOIN region ON region.id = incident_report.region_id
      WHERE incident_report.phenomenon_id = ${phenomenonId} AND ${read} AND region.retired_in IS NOT NULL
    ),
    -- Each to the current region that overlaps most with its last shape; ties go to the
    -- lowest id, so that the computation is reproducible. Some current region always
    -- overlaps it: ADR 0011 keeps the partition covering the whole metropolitan area.
    absorbed_by AS (
      SELECT retired_region.region_id AS retired_id, absorber.region_id AS current_id
      FROM retired_region
      CROSS JOIN LATERAL (
        SELECT geometry FROM region_state
        WHERE region_state.region_id = retired_region.region_id
        ORDER BY valid_from DESC
        LIMIT 1
      ) AS last_shape
      CROSS JOIN LATERAL (
        SELECT current_region.region_id FROM current_region
        WHERE ST_Intersects(current_region.geometry, last_shape.geometry)
        ORDER BY ST_Area(ST_Intersection(current_region.geometry, last_shape.geometry)) DESC, current_region.region_id
        LIMIT 1
      ) AS absorber
    ),
    report AS (
      SELECT incident_report.id, coalesce(absorbed_by.current_id, incident_report.region_id) AS region_id,
        incident_report.characteristic_values
      FROM incident_report
      LEFT JOIN absorbed_by ON absorbed_by.retired_id = incident_report.region_id
      WHERE incident_report.phenomenon_id = ${phenomenonId} AND ${read}
    )
    SELECT current_region.region_id, ${value} AS value
    FROM current_region
    LEFT JOIN report ON report.region_id = current_region.region_id
    GROUP BY current_region.region_id, current_region.population
  `;
}
