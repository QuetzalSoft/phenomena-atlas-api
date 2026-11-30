import { CompiledQuery, type Kysely } from "kysely";
import { type Db, type Job, PgBoss, type Queue, type Schedule, type ScheduleOptions, type SendOptions } from "pg-boss";
import type { Database } from "../db/database.js";
import type { TransactionManager } from "../db/transaction-manager.js";

/** The schema pg-boss lives in. Its tables are created by database/migrations, never by pg-boss. */
export const jobSchema = "pgboss";

export interface JobQueueOptions {
  url: string;
  /**
   * Whether this process works jobs and sends scheduled ones. Off, it only sends jobs and
   * writes schedules, which another process works.
   */
  workers: boolean;
}

/** A new, unstarted pg-boss over its own pool. */
export function createPgBoss({ url, workers }: JobQueueOptions): PgBoss {
  return new PgBoss({
    connectionString: url,
    schema: jobSchema,
    application_name: "phenomena-atlas-api jobs",
    // The schema is installed and upgraded by our migrations (ADR 0018), so a pg-boss whose
    // schema version differs refuses to start instead of changing the database itself.
    migrate: false,
    schedule: workers,
    supervise: workers,
  });
}

/**
 * The pg-boss operations the modules use. Every write goes through the transaction open in the
 * call chain, when there is one, so a job or a schedule exists only if the change that made it
 * commits.
 */
export class JobQueue {
  constructor(
    private readonly boss: PgBoss,
    private readonly transactions: TransactionManager,
    readonly workers: boolean,
  ) {}

  /** What pg-boss writes through: the open transaction, or the pool when there is none. */
  private get db(): Db {
    return executorOver(this.transactions.connection);
  }

  start(): Promise<unknown> {
    return this.boss.start();
  }

  /** Lets the jobs under way finish, then closes pg-boss's pool. */
  stop(): Promise<void> {
    return this.boss.stop({ graceful: true, close: true });
  }

  /** Creates the queue, or leaves an existing one as it is. */
  async createQueue(name: string, options: Omit<Queue, "name"> = {}): Promise<void> {
    if (!(await this.boss.getQueue(name))) {
      await this.boss.createQueue(name, options);
    }
  }

  send(name: string, data: object, options: Omit<SendOptions, "db"> = {}): Promise<string | null> {
    return this.boss.send(name, data, { ...options, db: this.db });
  }

  /** Creates or replaces the schedule with that name and key. */
  schedule(name: string, expression: string, data: object, options: Omit<ScheduleOptions, "db"> = {}): Promise<void> {
    return this.boss.schedule(name, expression, data, { ...options, db: this.db });
  }

  unschedule(name: string, key: string): Promise<void> {
    return this.boss.unschedule(name, key, { db: this.db });
  }

  /** Every schedule of the queue, page by page. */
  async schedules(name: string): Promise<Schedule[]> {
    const all: Schedule[] = [];
    for (;;) {
      const page = await this.boss.getSchedules(name, undefined, { limit: 1000, after: all.at(-1) });
      all.push(...page);
      if (page.length < 1000) {
        return all;
      }
    }
  }

  /** Sends a job to every queue subscribed to the event. */
  publish(event: string, data: object = {}): Promise<void> {
    return this.boss.publish(event, data, { db: this.db });
  }

  subscribe(event: string, name: string): Promise<void> {
    return this.boss.subscribe(event, name);
  }

  /**
   * Works the queue's jobs one at a time. A handler that throws fails the job, which pg-boss
   * retries as the queue says.
   */
  async work<T extends object>(name: string, handler: (job: Job<T>) => Promise<void>): Promise<void> {
    await this.boss.work<T>(name, async ([job]) => {
      if (job) {
        await handler(job);
      }
    });
  }
}

/** pg-boss's database interface over a Kysely connection or transaction. */
function executorOver(connection: Kysely<Database>): Db {
  return {
    executeSql: async (text, values = []) => {
      const { rows } = await connection.executeQuery(CompiledQuery.raw(text, values));
      return { rows };
    },
  };
}
