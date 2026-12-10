import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TransactionManager } from "../../../../libs/db/transaction-manager.js";
import type { JobQueue } from "../../../../libs/jobs/job-queue.js";
import type { PhenomenonIndexHistory } from "../../database/phenomenon-index-history.js";
import type { PhenomenonIndexRebuilder } from "../../database/phenomenon-index.rebuilder.js";
import type { PhenomenonIndexCalculatorPort } from "../../database/phenomenon-index.calculator.port.js";
import type { PhenomenonIndexSchedulerPort } from "../../database/phenomenon-index.scheduler.port.js";
import type { PhenomenonRepositoryPort } from "../../database/phenomenon.repository.port.js";
import { PhenomenonIndexJobs } from "./phenomenon-index.jobs.js";

// What a job does when its work fails or finds nothing to do. The happy paths, against a real
// pg-boss and database, are in tests/index-recomputation.e2e-spec.ts.
describe("PhenomenonIndexJobs", () => {
  let logged: { level: string; message: string }[];
  const failing = () => Promise.reject(new Error("deadlock detected"));

  beforeEach(() => {
    logged = [];
    for (const level of ["log", "error"] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((message: unknown) => {
        logged.push({ level, message: String(message) });
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function jobs(parts: { calculator?: object; rebuilder?: object; history?: object }) {
    return new PhenomenonIndexJobs(
      {} as JobQueue,
      {} as TransactionManager,
      (parts.calculator ?? {}) as PhenomenonIndexCalculatorPort,
      {} as PhenomenonIndexSchedulerPort,
      {} as PhenomenonRepositoryPort,
      (parts.history ?? {}) as PhenomenonIndexHistory,
      (parts.rebuilder ?? {}) as PhenomenonIndexRebuilder,
    );
  }

  it("logs a failed computation and fails the job, so pg-boss retries it", async () => {
    await expect(jobs({ calculator: { recompute: failing } }).recompute(4)).rejects.toThrow("deadlock detected");
    expect(logged).toEqual([{ level: "error", message: "Computing the index of phenomenon 4 failed: deadlock detected" }]);
  });

  it("logs a failed rebuild and fails the job, so pg-boss retries it", async () => {
    await expect(jobs({ rebuilder: { rebuild: failing } }).rebuild(9)).rejects.toThrow("deadlock detected");
    expect(logged).toEqual([{ level: "error", message: "Rebuilding the index history of phenomenon 9 failed: deadlock detected" }]);
  });

  it("logs how many snapshots the daily thinning deleted, and nothing when it deleted none", async () => {
    let deleted = 12;
    const thinning = jobs({ history: { thin: () => Promise.resolve(deleted) } });
    await thinning.thinHistory();
    deleted = 0;
    await thinning.thinHistory();
    expect(logged).toEqual([{ level: "log", message: "Index history: 12 snapshots thinned." }]);
  });
});
