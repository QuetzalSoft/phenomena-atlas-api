import type { IncidentReportDraft } from "../domain/incident-report.js";

/** A checked report, ready to store. */
export interface NewIncidentReport extends IncidentReportDraft {
  phenomenonId: number;
  authorAccountId: string;
}

/** A bulk load: one file, stored whole. */
export interface NewIncidentReportLoad {
  phenomenonId: number;
  accountId: string;
  fileHash: string;
  reports: readonly IncidentReportDraft[];
}

export interface IncidentReportRepositoryPort {
  /** Stores a report and returns its id. */
  insert(report: NewIncidentReport): Promise<number>;

  /** Whether this file (by its hash) was already loaded into the phenomenon. */
  loadExists(phenomenonId: number, fileHash: string): Promise<boolean>;

  /** Records a load and stores all its reports under it. */
  insertLoad(load: NewIncidentReportLoad): Promise<{ id: number; createdAt: Date }>;

  /** Removes a report. Resolves to false when there was none. */
  delete(id: number): Promise<boolean>;

  /** Runs `work` in one transaction. See TransactionManager.run. */
  transaction<T>(work: () => Promise<T>): Promise<T>;
}
