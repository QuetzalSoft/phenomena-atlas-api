import { type RawBuilder, sql } from "kysely";

/**
 * The condition that selects the reports to read by their ids: those greater than `after`,
 * every one when it is null, and at most `upTo`. With no report at all (`upTo` null) nothing is
 * read: count and sum are 0, the rest undefined.
 */
export function reportsReadByIds({ after, upTo }: { after: number | null; upTo: number | null }): RawBuilder<boolean> {
  return upTo === null ? sql<boolean>`false` : sql<boolean>`incident_report.id <= ${upTo}${after === null ? sql`` : sql` AND incident_report.id > ${after}`}`;
}

/**
 * One row per region of the current partition, with the weighting function's value over the
 * phenomenon's reports that `read`, a condition on `incident_report`, selects. A region without
 * reports still gets its row.
 */
export function valuesSql(
  phenomenonId: number,
  value: RawBuilder<number | null>,
  read: RawBuilder<boolean>,
): RawBuilder<{ region_id: number; value: number | null }> {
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
