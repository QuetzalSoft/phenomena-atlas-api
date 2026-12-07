import { type RawBuilder, sql } from "kysely";
import { indexHistoryTimeZone } from "./phenomenon-index-history.js";

/**
 * The instant from which a report of `incident_report` counts in a rebuilt history (ADR 0032):
 * a report loaded in bulk counts at the end of its `occurred_on` day in the metropolitan area,
 * or at its load time if that is earlier, and any other report counts when it was filed.
 */
export const reportEffectiveAt: RawBuilder<Date> = sql<Date>`
  CASE
    WHEN incident_report.load_id IS NULL THEN incident_report.created_at
    ELSE least(((incident_report.occurred_on + 1)::timestamp AT TIME ZONE ${indexHistoryTimeZone}), incident_report.created_at)
  END
`;
