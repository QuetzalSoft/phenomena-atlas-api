import { Injectable } from "@nestjs/common";
import { TransactionManager } from "../../../libs/db/transaction-manager.js";
import type { IncidentReportRepositoryPort, NewIncidentReport, NewIncidentReportLoad } from "./incident-report.repository.port.js";

@Injectable()
export class IncidentReportRepository implements IncidentReportRepositoryPort {
  constructor(private readonly transactions: TransactionManager) {}

  private get db() {
    return this.transactions.connection;
  }

  async insert(report: NewIncidentReport): Promise<number> {
    const row = await this.db
      .insertInto("incident_report")
      .values({
        phenomenon_id: report.phenomenonId,
        region_id: report.regionId,
        author_account_id: report.authorAccountId,
        occurred_on: report.occurredOn,
        description: report.description ?? null,
        characteristic_values: JSON.stringify(report.values),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return row.id;
  }

  async loadExists(phenomenonId: number, fileHash: string): Promise<boolean> {
    const row = await this.db
      .selectFrom("incident_report_load")
      .select("id")
      .where("phenomenon_id", "=", phenomenonId)
      .where("file_hash", "=", fileHash)
      .executeTakeFirst();
    return row !== undefined;
  }

  async insertLoad(load: NewIncidentReportLoad): Promise<{ id: number; createdAt: Date }> {
    const { id, created_at: createdAt } = await this.db
      .insertInto("incident_report_load")
      .values({ phenomenon_id: load.phenomenonId, account_id: load.accountId, file_hash: load.fileHash, report_count: load.reports.length })
      .returning(["id", "created_at"])
      .executeTakeFirstOrThrow();
    // Chunked: PostgreSQL accepts at most 65,535 parameters in one statement.
    const chunkSize = 1000;
    for (let start = 0; start < load.reports.length; start += chunkSize) {
      await this.db
        .insertInto("incident_report")
        .values(
          load.reports.slice(start, start + chunkSize).map((report) => ({
            phenomenon_id: load.phenomenonId,
            region_id: report.regionId,
            author_account_id: load.accountId,
            occurred_on: report.occurredOn,
            description: report.description ?? null,
            characteristic_values: JSON.stringify(report.values),
            load_id: id,
          })),
        )
        .execute();
    }
    return { id, createdAt };
  }

  async delete(id: number): Promise<boolean> {
    const result = await this.db.deleteFrom("incident_report").where("id", "=", id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  transaction<T>(work: () => Promise<T>): Promise<T> {
    return this.transactions.run(work);
  }
}
