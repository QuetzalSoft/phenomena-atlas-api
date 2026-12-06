import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { TransactionManager } from "../../../../libs/db/transaction-manager.js";
import { JobQueue } from "../../../../libs/jobs/job-queue.js";
import { partitionVersionSavedEvent } from "../../../region/region.public.js";
import { indexHistoryTimeZone, PhenomenonIndexHistory } from "../../database/phenomenon-index-history.js";
import { PhenomenonIndexRebuilder } from "../../database/phenomenon-index.rebuilder.js";
import type { PhenomenonIndexCalculatorPort } from "../../database/phenomenon-index.calculator.port.js";
import { type PhenomenonIndexJob, phenomenonIndexQueue, phenomenonIndexRebuildQueue } from "../../database/phenomenon-index.scheduler.js";
import type { PhenomenonIndexSchedulerPort } from "../../database/phenomenon-index.scheduler.port.js";
import type { PhenomenonRepositoryPort } from "../../database/phenomenon.repository.port.js";
import { planReconciliation } from "../../database/refresh-schedule.js";
import { PHENOMENON_INDEX_CALCULATOR, PHENOMENON_INDEX_SCHEDULER, PHENOMENON_REPOSITORY } from "../../phenomenon.di-tokens.js";

/** Turns a new partition version into a computation of every published phenomenon. */
export const phenomenonIndexFanOutQueue = "phenomenon-index-fan-out";

/** Thins the index history once a day (ADR 0023). */
export const phenomenonIndexHistoryQueue = "phenomenon-index-history-thinning";

/**
 * Three retries, 30 seconds apart and doubling, at most 10 minutes. A computation that still
 * fails is left failed, and the next occurrence of its schedule tries again.
 */
const retries = { retryLimit: 3, retryDelay: 30, retryBackoff: true, retryDelayMax: 600 };

/**
 * The phenomenon index's queues and workers. See ADR 0018 in the system repository.
 *
 * On bootstrap it creates the queues and the subscription, which sends and schedules need even
 * in a process that works no jobs. A process that works them also reconciles the schedules with
 * the published phenomena and queues the indexes that are outdated: both are a safety net, and
 * a backfill for phenomena published before this existed.
 */
@Injectable()
export class PhenomenonIndexJobs implements OnApplicationBootstrap {
  private readonly logger = new Logger("Index");

  constructor(
    private readonly jobs: JobQueue,
    private readonly transactions: TransactionManager,
    @Inject(PHENOMENON_INDEX_CALCULATOR) private readonly calculator: PhenomenonIndexCalculatorPort,
    @Inject(PHENOMENON_INDEX_SCHEDULER) private readonly scheduler: PhenomenonIndexSchedulerPort,
    @Inject(PHENOMENON_REPOSITORY) private readonly phenomena: PhenomenonRepositoryPort,
    private readonly history: PhenomenonIndexHistory,
    private readonly rebuilder: PhenomenonIndexRebuilder,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.jobs.createQueue(phenomenonIndexQueue, { policy: "stately", ...retries });
    // Without a key, `stately` folds the partition versions saved before a fan-out runs into one.
    await this.jobs.createQueue(phenomenonIndexFanOutQueue, { policy: "stately", ...retries });
    await this.jobs.subscribe(partitionVersionSavedEvent, phenomenonIndexFanOutQueue);
    await this.jobs.createQueue(phenomenonIndexHistoryQueue, { policy: "stately", ...retries });
    // A rebuild is long: one at a time per phenomenon, and a request that arrives while one runs
    // waits for it.
    // Up to an hour: a year of steps over many reports takes longer than pg-boss's default.
    await this.jobs.createQueue(phenomenonIndexRebuildQueue, { policy: "stately", expireInSeconds: 3600, ...retries });
    if (!this.jobs.workers) {
      return;
    }
    // Past midnight in the metropolitan area, so that the day before is complete.
    await this.jobs.schedule(phenomenonIndexHistoryQueue, "30 3 * * *", {}, { tz: indexHistoryTimeZone });
    await this.jobs.work<PhenomenonIndexJob>(phenomenonIndexQueue, ({ data }) => this.recompute(data.phenomenonId));
    await this.jobs.work<PhenomenonIndexJob>(phenomenonIndexRebuildQueue, ({ data }) => this.rebuild(data.phenomenonId));
    await this.jobs.work(phenomenonIndexFanOutQueue, () => this.recomputeAllPublished());
    await this.jobs.work(phenomenonIndexHistoryQueue, () => this.thinHistory());
    await this.reconcile();
  }

  /** One job: a failure is logged and thrown, so the job fails and is retried. */
  async recompute(phenomenonId: number): Promise<void> {
    try {
      await this.calculator.recompute(phenomenonId);
    } catch (error) {
      this.logger.error(`Computing the index of phenomenon ${phenomenonId} failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }

  /** One job: a failure is logged and thrown, so the job fails and is retried; the request stays. */
  async rebuild(phenomenonId: number): Promise<void> {
    try {
      await this.rebuilder.rebuild(phenomenonId);
    } catch (error) {
      this.logger.error(`Rebuilding the index history of phenomenon ${phenomenonId} failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }

  async thinHistory(): Promise<void> {
    const deleted = await this.history.thin();
    if (deleted > 0) {
      this.logger.log(`Index history: ${deleted} snapshots thinned.`);
    }
  }

  async recomputeAllPublished(): Promise<void> {
    await this.transactions.run(async () => {
      for (const { id } of await this.phenomena.findPublished()) {
        await this.scheduler.recomputeNow(id);
      }
    });
  }

  /** Makes the schedules match the published phenomena, and queues every outdated index. */
  async reconcile(): Promise<void> {
    await this.transactions.run(async () => {
      const schedules = await this.jobs.schedules(phenomenonIndexQueue);
      const plan = planReconciliation(
        schedules.map((schedule) => ({ key: schedule.key, rule: schedule.cron })),
        await this.phenomena.findPublished(),
      );
      for (const { id, refreshIntervalMinutes } of plan.schedule) {
        await this.scheduler.schedule(id, refreshIntervalMinutes);
      }
      for (const key of plan.unschedule) {
        await this.scheduler.unschedule(Number(key));
      }
      const outdated = await this.calculator.findOutdated();
      for (const id of outdated) {
        await this.scheduler.recomputeNow(id);
      }
      if (plan.schedule.length + plan.unschedule.length + outdated.length > 0) {
        this.logger.log(
          `Index schedules: ${plan.schedule.length} written, ${plan.unschedule.length} removed; ${outdated.length} outdated indexes queued.`,
        );
      }
    });
  }
}
