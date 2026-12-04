import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { JobQueue } from "../jobs/job-queue.js";
import { MAIL_SENDER, type MailMessage, type MailSender } from "./mail-message.js";

/** The pg-boss queue of mail waiting to be sent. */
export const mailQueue = "mail";

/**
 * Five retries, a minute apart and doubling, at most an hour: an SMTP outage of about half
 * an hour loses no mail. Then the job stays failed, visible in pg-boss's dashboard.
 */
const retries = { retryLimit: 5, retryDelay: 60, retryBackoff: true, retryDelayMax: 3600 };

/**
 * Where modules leave mail to be sent. A mail is a job, written in the transaction open in
 * the call chain, so it is sent only if the change that caused it commits, and a slow or
 * unreachable mail server never fails a request. See ADR 0027 in the system repository.
 */
@Injectable()
export class Mailbox implements OnApplicationBootstrap {
  private readonly logger = new Logger("Mail");

  constructor(
    private readonly jobs: JobQueue,
    @Inject(MAIL_SENDER) private readonly sender: MailSender,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.jobs.createQueue(mailQueue, retries);
    if (this.jobs.workers) {
      await this.jobs.work<MailMessage>(mailQueue, ({ data }) => this.deliver(data));
    }
  }

  /** Queues the mail. */
  async post(message: MailMessage): Promise<void> {
    await this.jobs.send(mailQueue, message);
  }

  /** One job: a failure is logged and thrown, so the job fails and is retried. */
  async deliver(message: MailMessage): Promise<void> {
    try {
      await this.sender.send(message);
    } catch (error) {
      // The address stays out of the log: it is personal data, and the job holds it.
      this.logger.error(`Sending the mail "${message.subject}" failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }
}
