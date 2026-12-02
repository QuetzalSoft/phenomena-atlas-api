import { Injectable } from "@nestjs/common";
import { sql } from "kysely";
import { TransactionManager } from "../../../libs/db/transaction-manager.js";

/** Where a day of the index history starts and ends: the metropolitan area's. */
export const indexHistoryTimeZone = "America/Mexico_City";

/** How many days back every snapshot is kept. Before that, only the last one of each day. */
export const indexHistoryWholeDays = 7;

/** The saved computations of every phenomenon's index. See ADR 0023 in the system repository. */
@Injectable()
export class PhenomenonIndexHistory {
  constructor(private readonly transactions: TransactionManager) {}

  /**
   * Deletes every snapshot older than the whole days that is not the last of its day, and
   * returns how many. Run daily, it leaves one snapshot per day before the whole days.
   */
  async thin(): Promise<number> {
    const result = await sql`
      DELETE FROM phenomenon_index_snapshot AS snapshot
      USING (
        SELECT id, row_number() OVER (
          PARTITION BY phenomenon_id, (computed_at AT TIME ZONE ${indexHistoryTimeZone})::date
          ORDER BY computed_at DESC, id DESC
        ) AS rank
        FROM phenomenon_index_snapshot
        WHERE computed_at < now() - make_interval(days => ${indexHistoryWholeDays})
      ) AS old
      WHERE snapshot.id = old.id AND old.rank > 1
    `.execute(this.transactions.connection);
    return Number(result.numAffectedRows ?? 0);
  }
}
