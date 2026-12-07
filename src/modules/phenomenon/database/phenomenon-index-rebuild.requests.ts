import { Inject, Injectable } from "@nestjs/common";
import { sql } from "kysely";
import { TransactionManager } from "../../../libs/db/transaction-manager.js";
import { PHENOMENON_INDEX_SCHEDULER } from "../phenomenon.di-tokens.js";
import { indexHistoryTimeZone } from "./phenomenon-index-history.js";
import type { PhenomenonIndexSchedulerPort } from "./phenomenon-index.scheduler.port.js";

/**
 * Asks for the rebuild of a phenomenon's index history after reports from the past were loaded.
 * See ADR 0032 in the system repository.
 */
@Injectable()
export class PhenomenonIndexRebuildRequests {
  constructor(
    private readonly transactions: TransactionManager,
    @Inject(PHENOMENON_INDEX_SCHEDULER) private readonly scheduler: PhenomenonIndexSchedulerPort,
  ) {}

  /**
   * Records that the history must be rebuilt from `fromDate`, a `YYYY-MM-DD` day in the
   * metropolitan area, and queues the rebuild. Writes in the open transaction, so it takes
   * effect only if the load that asks for it commits.
   *
   * Nothing is asked for when the phenomenon has no computation yet, as its first one counts
   * every report, or when the day is not past: a report counts from the end of its day, so a
   * report about today counts from the next computation like any other. A request already
   * waiting keeps the earlier of the two days. A rebuild goes back one year at most, and
   * reports older than that count all at once, in its first step.
   *
   * Resolves to whether a rebuild was asked for.
   */
  async request(phenomenonId: number, fromDate: string): Promise<boolean> {
    const { rows } = await sql<{ phenomenon_id: number }>`
      INSERT INTO phenomenon_index_rebuild_request AS request (phenomenon_id, from_date)
      SELECT
        computation.phenomenon_id,
        greatest(${fromDate}::date, ((now() AT TIME ZONE ${indexHistoryTimeZone})::date - interval '1 year')::date)
      FROM phenomenon_index_computation AS computation
      WHERE computation.phenomenon_id = ${phenomenonId}
        AND ((${fromDate}::date + 1)::timestamp AT TIME ZONE ${indexHistoryTimeZone}) <= computation.computed_at
      ON CONFLICT (phenomenon_id) DO UPDATE
        SET from_date = least(request.from_date, EXCLUDED.from_date), requested_at = now()
      RETURNING request.phenomenon_id
    `.execute(this.transactions.connection);
    if (rows.length === 0) {
      return false;
    }
    await this.scheduler.rebuildHistoryNow(phenomenonId);
    return true;
  }
}
