import { CategoryReader } from "../src/modules/category/category.public.js";
import { type Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../src/libs/db/database.js";
import { TransactionManager } from "../src/libs/db/transaction-manager.js";
import { createPgBoss, JobQueue } from "../src/libs/jobs/job-queue.js";
import { ChangePhenomenonStatusCommand } from "../src/modules/phenomenon/commands/change-phenomenon-status/change-phenomenon-status.command.js";
import { ChangePhenomenonStatusService } from "../src/modules/phenomenon/commands/change-phenomenon-status/change-phenomenon-status.service.js";
import { phenomenonIndexFanOutQueue, phenomenonIndexHistoryQueue, PhenomenonIndexJobs } from "../src/modules/phenomenon/commands/recompute-index/phenomenon-index.jobs.js";
import { UpdatePhenomenonCommand } from "../src/modules/phenomenon/commands/update-phenomenon/update-phenomenon.command.js";
import { UpdatePhenomenonService } from "../src/modules/phenomenon/commands/update-phenomenon/update-phenomenon.service.js";
import { PhenomenonIndexHistory } from "../src/modules/phenomenon/database/phenomenon-index-history.js";
import { PhenomenonIndexRebuilder } from "../src/modules/phenomenon/database/phenomenon-index.rebuilder.js";
import { PhenomenonIndexCalculator } from "../src/modules/phenomenon/database/phenomenon-index.calculator.js";
import { PhenomenonIndexScheduler, phenomenonIndexQueue } from "../src/modules/phenomenon/database/phenomenon-index.scheduler.js";
import { PhenomenonRepository } from "../src/modules/phenomenon/database/phenomenon.repository.js";
import { refreshRule } from "../src/modules/phenomenon/database/refresh-schedule.js";
import type { PhenomenonDefinition } from "../src/modules/phenomenon/domain/phenomenon.entity.js";
import { partitionVersionSavedEvent } from "../src/modules/region/region.public.js";
import { createIsolatedDatabase } from "./support/database.js";
import { computationOf, count, createAuthor, fileReports, indexOf, insertPhenomenon, of, seedPartition, victims } from "./support/phenomenon-index.js";

// Each describe has a database of its own, with the partition of support/phenomenon-index.ts and
// a pg-boss wired as the application wires it: what is queued and scheduled depends on every
// phenomenon in the database.

/** The pieces of the phenomenon module over one transaction manager, as the application injects them. */
async function isolated(name: string, { workers }: { workers: boolean }) {
  const url = await createIsolatedDatabase(name);
  const db = createDatabase(url);
  await seedPartition(db);
  const transactions = new TransactionManager(db);
  const queue = new JobQueue(createPgBoss({ url, workers }), transactions, workers);
  await queue.start();
  const repository = new PhenomenonRepository(transactions);
  const calculator = new PhenomenonIndexCalculator(transactions);
  const scheduler = new PhenomenonIndexScheduler(queue);
  const indexJobs = new PhenomenonIndexJobs(queue, transactions, calculator, scheduler, repository, new PhenomenonIndexHistory(transactions), new PhenomenonIndexRebuilder(transactions, scheduler));
  await indexJobs.onApplicationBootstrap();
  return {
    db,
    queue,
    indexJobs,
    scheduler,
    transactions,
    author: await createAuthor(db),
    changeStatus: (id: number, baseRevision: number, status: "published" | "archived") =>
      new ChangePhenomenonStatusService(repository, scheduler).execute(new ChangePhenomenonStatusCommand(id, baseRevision, status)),
    update: (id: number, baseRevision: number, refreshIntervalMinutes?: number, name = "Gender violence") =>
      new UpdatePhenomenonService(repository, scheduler, new CategoryReader(transactions)).execute(
        new UpdatePhenomenonCommand(id, baseRevision, definition(name), { refreshIntervalMinutes }),
      ),
    close: async () => {
      await queue.stop();
      await db.destroy();
    },
  };
}

const definition = (name: string): PhenomenonDefinition => ({ name, description: "", characteristics: [victims], weightingFunction: count });

/** The phenomenon's schedule, as pg-boss stores it. */
const scheduleOf = async (db: Kysely<Database>, id: number) =>
  (await sql<{ cron: string; kind: string }>`SELECT cron, kind FROM pgboss.schedule WHERE name = ${phenomenonIndexQueue} AND key = ${String(id)}`.execute(db))
    .rows[0];

/** The phenomenon's index jobs, oldest first. */
const jobsOf = async (db: Kysely<Database>, id: number) =>
  (
    await sql<{ state: string; retry_count: number; retry_limit: number }>`
      SELECT state, retry_count, retry_limit FROM pgboss.job
      WHERE name = ${phenomenonIndexQueue} AND singleton_key = ${String(id)}
      ORDER BY created_on
    `.execute(db)
  ).rows;

/** Resolves once `check` holds, polling, or fails after `timeoutMs`. */
async function eventually(check: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for the condition.");
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

describe("scheduling a phenomenon's index", () => {
  let app: Awaited<ReturnType<typeof isolated>>;

  beforeAll(async () => {
    app = await isolated("index_scheduling", { workers: false });
  });

  afterAll(async () => {
    await app.close();
  });

  it("publishing schedules it at its refresh interval and queues a computation", async () => {
    const id = await insertPhenomenon(app.db, count, { status: "draft", revision: 1 });

    expect((await app.changeStatus(id, 1, "published")).isOk()).toBe(true);

    expect(await scheduleOf(app.db, id)).toMatchObject({ kind: "rrule", cron: expect.stringContaining("RRULE:FREQ=MINUTELY;INTERVAL=60") as string });
    expect(await jobsOf(app.db, id)).toEqual([{ state: "created", retry_count: 0, retry_limit: 3 }]);
    // Publishing no longer computes: the job does.
    expect(await computationOf(app.db, id)).toBeUndefined();
  });

  it("writes the schedule and the job in the transaction of the change, so a rollback leaves neither", async () => {
    const id = await insertPhenomenon(app.db, count);

    await expect(
      app.transactions.run(async () => {
        await app.scheduler.schedule(id, 60);
        await app.scheduler.recomputeNow(id);
        throw new Error("Rolled back.");
      }),
    ).rejects.toThrow("Rolled back.");

    expect(await scheduleOf(app.db, id)).toBeUndefined();
    expect(await jobsOf(app.db, id)).toEqual([]);
  });

  it("archiving removes the schedule", async () => {
    const id = await insertPhenomenon(app.db, count, { status: "draft", revision: 1 });
    await app.changeStatus(id, 1, "published");

    expect((await app.changeStatus(id, 2, "archived")).isOk()).toBe(true);

    expect(await scheduleOf(app.db, id)).toBeUndefined();
  });

  it("a new refresh interval replaces the schedule", async () => {
    const id = await insertPhenomenon(app.db, count, { status: "draft", revision: 1 });
    await app.changeStatus(id, 1, "published");

    expect((await app.update(id, 2, 15)).isOk()).toBe(true);

    expect((await scheduleOf(app.db, id))?.cron).toContain("INTERVAL=15");
  });

  it("editing a published phenomenon queues one computation, however many edits come before it runs", async () => {
    const id = await insertPhenomenon(app.db, count, { status: "draft", revision: 1 });
    await app.changeStatus(id, 1, "published");

    await app.update(id, 2, undefined, "Renamed once");
    await app.update(id, 3, undefined, "Renamed twice");

    expect(await jobsOf(app.db, id)).toHaveLength(1);
  });

  it("editing a draft schedules and queues nothing", async () => {
    const id = await insertPhenomenon(app.db, count, { status: "draft", revision: 1 });

    expect((await app.update(id, 1, 15)).isOk()).toBe(true);

    expect(await scheduleOf(app.db, id)).toBeUndefined();
    expect(await jobsOf(app.db, id)).toEqual([]);
  });

  it("a new partition version is fanned out to one computation per published phenomenon", async () => {
    const published = await insertPhenomenon(app.db, count);
    const draft = await insertPhenomenon(app.db, count, { status: "draft" });

    await app.queue.publish(partitionVersionSavedEvent, { version: 2 });
    const fanOut = await sql<{ name: string }>`SELECT name FROM pgboss.job WHERE name = ${phenomenonIndexFanOutQueue}`.execute(app.db);
    expect(fanOut.rows).toHaveLength(1);

    // What the fan-out worker does.
    await app.indexJobs.recomputeAllPublished();
    expect(await jobsOf(app.db, published)).toHaveLength(1);
    expect(await jobsOf(app.db, draft)).toEqual([]);
  });
});

describe("reconciling the schedules on start", () => {
  let app: Awaited<ReturnType<typeof isolated>>;

  beforeAll(async () => {
    app = await isolated("index_reconciliation", { workers: false });
  });

  afterAll(async () => {
    await app.close();
  });

  it("schedules what is missing, fixes what differs, removes orphans, and keeps what matches", async () => {
    const missing = await insertPhenomenon(app.db, count);
    const differs = await insertPhenomenon(app.db, count);
    const matches = await insertPhenomenon(app.db, count);
    const archived = await insertPhenomenon(app.db, count, { status: "archived" });
    await app.queue.schedule(phenomenonIndexQueue, refreshRule(30, new Date()), { phenomenonId: differs }, { key: String(differs) });
    const kept = refreshRule(60, new Date("2026-01-01T00:00:00Z"));
    await app.queue.schedule(phenomenonIndexQueue, kept, { phenomenonId: matches }, { key: String(matches) });
    await app.queue.schedule(phenomenonIndexQueue, kept, { phenomenonId: archived }, { key: String(archived) });

    await app.indexJobs.reconcile();

    expect((await scheduleOf(app.db, missing))?.cron).toContain("INTERVAL=60");
    expect((await scheduleOf(app.db, differs))?.cron).toContain("INTERVAL=60");
    expect((await scheduleOf(app.db, matches))?.cron).toBe(kept);
    expect(await scheduleOf(app.db, archived)).toBeUndefined();
  });

  it("queues the published phenomena whose index is missing or outdated", async () => {
    const never = await insertPhenomenon(app.db, count);
    const archived = await insertPhenomenon(app.db, count, { status: "archived" });

    await app.indexJobs.reconcile();

    expect(await jobsOf(app.db, never)).toHaveLength(1);
    expect(await jobsOf(app.db, archived)).toEqual([]);
  });
});

// The workers poll their queues every 2 seconds, so a job takes a few seconds to be worked.
describe("working the index jobs", { timeout: 30_000 }, () => {
  let app: Awaited<ReturnType<typeof isolated>>;

  beforeAll(async () => {
    app = await isolated("index_workers", { workers: true });
  });

  afterAll(async () => {
    await app.close();
  });

  it("computes the index of a phenomenon once it is published", async () => {
    const id = await insertPhenomenon(app.db, count, { status: "draft", revision: 1 });
    await fileReports(app.db, app.author, id, [
      [1, {}],
      [3, {}],
    ]);

    await app.changeStatus(id, 1, "published");

    await eventually(async () => (await computationOf(app.db, id)) !== undefined);
    expect(await indexOf(app.db, id)).toEqual({ 1: 1, 2: 0, 3: 1, 4: 0 });
    expect(await computationOf(app.db, id)).toMatchObject({ phenomenon_revision: 2, partition_version: 1 });
  });

  it("thins the index history every day past midnight in Mexico City", async () => {
    const schedule = (
      await sql<{ cron: string; timezone: string }>`SELECT cron, timezone FROM pgboss.schedule WHERE name = ${phenomenonIndexHistoryQueue}`.execute(app.db)
    ).rows;
    expect(schedule).toEqual([{ cron: "30 3 * * *", timezone: "America/Mexico_City" }]);
  });

  it("recomputes after an edit, from the new revision", async () => {
    const id = await insertPhenomenon(app.db, count, { status: "draft", revision: 1 });
    await app.changeStatus(id, 1, "published");
    await eventually(async () => (await computationOf(app.db, id))?.phenomenon_revision === 2);

    await app.update(id, 2, undefined, "Renamed");

    await eventually(async () => (await computationOf(app.db, id))?.phenomenon_revision === 3);
  });

  it("fails a computation that throws, to be retried, and keeps the phenomenon published", async () => {
    const id = await insertPhenomenon(app.db, of("sum", "victims"), { status: "draft", revision: 1 });
    await fileReports(app.db, app.author, id, [[1, { victims: "many" }]]);

    expect((await app.changeStatus(id, 1, "published")).isOk()).toBe(true);

    // pg-boss counts the retry when it starts it, so the first failure leaves the count at 0.
    await eventually(async () => (await jobsOf(app.db, id)).some((job) => job.state === "retry"));
    const [failure] = (
      await sql<{ message: string }>`SELECT output->>'message' AS message FROM pgboss.job WHERE name = ${phenomenonIndexQueue} AND singleton_key = ${String(id)}`.execute(app.db)
    ).rows;
    expect(failure?.message).toMatch(/double precision/);
    expect(await computationOf(app.db, id)).toBeUndefined();
    const { status } = await app.db.selectFrom("phenomenon").select("status").where("id", "=", id).executeTakeFirstOrThrow();
    expect(status).toBe("published");
  });
});
