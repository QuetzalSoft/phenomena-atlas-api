import { type DynamicModule, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import type { Kysely } from "kysely";
import { createDatabase, DATABASE, type Database } from "./database.js";
import { TransactionManager } from "./transaction-manager.js";

export interface DatabaseOptions {
  url: string;
}

/** Provides the Kysely instance and the transaction manager to every module. */
@Module({})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  static forRoot(options: DatabaseOptions): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: [{ provide: DATABASE, useFactory: () => createDatabase(options.url) }, TransactionManager],
      exports: [DATABASE, TransactionManager],
    };
  }

  // The last thing to close: module destroy hooks, such as the job queue's graceful stop, may
  // still run queries.
  async onApplicationShutdown(): Promise<void> {
    await this.db.destroy();
  }
}
