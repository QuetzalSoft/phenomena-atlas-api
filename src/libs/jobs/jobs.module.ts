import { type DynamicModule, Inject, Module, type OnModuleDestroy } from "@nestjs/common";
import { TransactionManager } from "../db/transaction-manager.js";
import { createPgBoss, JobQueue, type JobQueueOptions } from "./job-queue.js";

/**
 * Provides the started job queue to every module. Modules create their queues and register
 * their workers on application bootstrap, once every module is initialized.
 */
@Module({})
export class JobsModule implements OnModuleDestroy {
  constructor(@Inject(JobQueue) private readonly jobs: JobQueue) {}

  static forRoot(options: JobQueueOptions): DynamicModule {
    return {
      module: JobsModule,
      global: true,
      providers: [
        {
          provide: JobQueue,
          inject: [TransactionManager],
          useFactory: async (transactions: TransactionManager) => {
            const jobs = new JobQueue(createPgBoss(options), transactions, options.workers);
            await jobs.start();
            return jobs;
          },
        },
      ],
      exports: [JobQueue],
    };
  }

  // The database pool closes on application shutdown, after this, so the jobs under way can
  // still finish.
  async onModuleDestroy(): Promise<void> {
    await this.jobs.stop();
  }
}
