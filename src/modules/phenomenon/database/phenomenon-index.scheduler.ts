import { Injectable } from "@nestjs/common";
import { JobQueue } from "../../../libs/jobs/job-queue.js";
import type { PhenomenonIndexSchedulerPort } from "./phenomenon-index.scheduler.port.js";
import { refreshRule } from "./refresh-schedule.js";

/**
 * The queue of phenomenon index computations, one job per computation, with the phenomenon's id
 * as its singleton key. Its `stately` policy keeps at most one job waiting and one running per
 * phenomenon, so a burst of changes queues one computation.
 */
export const phenomenonIndexQueue = "phenomenon-index";

/**
 * The queue of index history rebuilds, one job per phenomenon at a time, keyed by its id like
 * `phenomenonIndexQueue`. See ADR 0032 in the system repository.
 */
export const phenomenonIndexRebuildQueue = "phenomenon-index-rebuild";

/** The data of a job in `phenomenonIndexQueue` or `phenomenonIndexRebuildQueue`. */
export interface PhenomenonIndexJob {
  phenomenonId: number;
}

@Injectable()
export class PhenomenonIndexScheduler implements PhenomenonIndexSchedulerPort {
  constructor(private readonly jobs: JobQueue) {}

  schedule(phenomenonId: number, refreshIntervalMinutes: number): Promise<void> {
    const key = String(phenomenonId);
    return this.jobs.schedule(phenomenonIndexQueue, refreshRule(refreshIntervalMinutes, new Date()), job(phenomenonId), {
      key,
      singletonKey: key,
      // After downtime, one computation for the occurrences missed, not one per occurrence.
      missed: "once",
    });
  }

  unschedule(phenomenonId: number): Promise<void> {
    return this.jobs.unschedule(phenomenonIndexQueue, String(phenomenonId));
  }

  async recomputeNow(phenomenonId: number): Promise<void> {
    await this.jobs.send(phenomenonIndexQueue, job(phenomenonId), { singletonKey: String(phenomenonId) });
  }

  async rebuildHistoryNow(phenomenonId: number): Promise<void> {
    await this.jobs.send(phenomenonIndexRebuildQueue, job(phenomenonId), { singletonKey: String(phenomenonId) });
  }
}

const job = (phenomenonId: number): PhenomenonIndexJob => ({ phenomenonId });
