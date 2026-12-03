import { Injectable } from "@nestjs/common";
import { sql } from "kysely";
import { TransactionManager } from "../../../libs/db/transaction-manager.js";
import type { Characteristic } from "../domain/characteristic.js";
import type { PhenomenonStatus } from "../domain/phenomenon.entity.js";
import { phenomenonIndexLockSpace } from "./phenomenon-index.calculator.js";

/** What other modules may read about a phenomenon. */
export interface PhenomenonSummary {
  id: number;
  name: string;
  status: PhenomenonStatus;
  characteristics: Characteristic[];
}

/** Reads phenomena for other modules, inside their transaction when one is open. */
@Injectable()
export class PhenomenonReader {
  constructor(private readonly transactions: TransactionManager) {}

  /**
   * The phenomenon with that id, or undefined. Inside a transaction it stays as read until
   * the transaction ends: no change of status or definition can interleave, and no computation
   * of its index can start, so that a report filed meanwhile is never missed (ADR 0021).
   */
  async findShared(id: number): Promise<PhenomenonSummary | undefined> {
    // Shared: reports of the same phenomenon can still be filed side by side.
    await sql`SELECT pg_advisory_xact_lock_shared(${phenomenonIndexLockSpace}::integer, ${id}::integer)`.execute(this.transactions.connection);
    const row = await this.transactions.connection
      .selectFrom("phenomenon")
      .select(["id", "name", "status", "characteristics"])
      .where("id", "=", id)
      .forShare()
      .executeTakeFirst();
    // Only ever written from a checked domain definition.
    return row && { id: row.id, name: row.name, status: row.status, characteristics: row.characteristics as Characteristic[] };
  }
}
