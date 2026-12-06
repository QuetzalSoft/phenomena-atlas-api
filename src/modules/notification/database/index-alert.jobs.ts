import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { JobQueue } from "../../../libs/jobs/job-queue.js";
import { type IndexSnapshotSaved, indexSnapshotSavedEvent } from "../../phenomenon/phenomenon.public.js";
import { NOTIFICATION_OPTIONS, type NotificationJobOptions } from "../notification.di-tokens.js";
import { IndexAlertDetector, type NotificationDeliveryJob, notificationDeliveryQueue } from "./index-alert-detector.js";
import { NotificationDeliverer } from "./notification-deliverer.js";

/** Checks each snapshot the live computation saves, one job per snapshot. */
export const indexAlertCheckQueue = "index-alert-check";

/** Like the index's: three retries, 30 seconds apart and doubling, at most 10 minutes. */
const checkRetries = { retryLimit: 3, retryDelay: 30, retryBackoff: true, retryDelayMax: 600 };

/** Like the mailbox's: an SMTP outage of about half an hour loses no mail. */
const deliveryRetries = { retryLimit: 5, retryDelay: 60, retryBackoff: true, retryDelayMax: 3600 };

/**
 * The two jobs of ADR 0029: detecting the regions a snapshot worsened, then mailing them. Both
 * run outside the computation's transaction and lock, so they never hold it up or roll it back.
 * With notifications off, their jobs complete without doing anything.
 */
@Injectable()
export class IndexAlertJobs implements OnApplicationBootstrap {
  private readonly logger = new Logger("Notifications");

  constructor(
    private readonly jobs: JobQueue,
    private readonly detector: IndexAlertDetector,
    private readonly deliverer: NotificationDeliverer,
    @Inject(NOTIFICATION_OPTIONS) private readonly options: NotificationJobOptions,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.jobs.createQueue(indexAlertCheckQueue, checkRetries);
    await this.jobs.subscribe(indexSnapshotSavedEvent, indexAlertCheckQueue);
    await this.jobs.createQueue(notificationDeliveryQueue, deliveryRetries);
    if (!this.jobs.workers) {
      return;
    }
    await this.jobs.work<IndexSnapshotSaved>(indexAlertCheckQueue, ({ data }) => this.check(data));
    await this.jobs.work<NotificationDeliveryJob>(notificationDeliveryQueue, ({ data }) => this.deliver(data.snapshotId));
  }

  /** One job: a failure is logged and thrown, so the job fails and is retried. */
  async check({ phenomenonId, snapshotId }: IndexSnapshotSaved): Promise<void> {
    if (!this.options.enabled) {
      return;
    }
    try {
      await this.detector.check(phenomenonId, snapshotId);
    } catch (error) {
      this.logger.error(`Checking snapshot ${snapshotId} of phenomenon ${phenomenonId} failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }

  /** One job: the deliverer logs what fails, and a retry mails only the accounts not yet mailed. */
  async deliver(snapshotId: number): Promise<void> {
    if (!this.options.enabled) {
      return;
    }
    await this.deliverer.deliver(snapshotId);
  }
}
