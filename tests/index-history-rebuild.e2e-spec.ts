import { randomUUID } from "node:crypto";
import { type Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatabase, type Database } from "../src/libs/db/database.js";
import { TransactionManager } from "../src/libs/db/transaction-manager.js";
import { PhenomenonIndexCalculator } from "../src/modules/phenomenon/database/phenomenon-index.calculator.js";
import { PhenomenonIndexRebuildRequests } from "../src/modules/phenomenon/database/phenomenon-index-rebuild.requests.js";
import { startOfDay } from "../src/modules/phenomenon/database/phenomenon-index-rebuild.steps.js";
import { PhenomenonIndexRebuilder } from "../src/modules/phenomenon/database/phenomenon-index.rebuilder.js";
import type { PhenomenonIndexSchedulerPort } from "../src/modules/phenomenon/database/phenomenon-index.scheduler.port.js";
import { indexHistoryWindow } from "../src/modules/phenomenon/queries/get-phenomenon-index-history/index-history-window.js";
import { createIsolatedDatabase } from "./support/database.js";
import { computationOf, count, createAuthor, indexOf, insertPhenomenon, seedPartition } from "./support/phenomenon-index.js";

const timeZone = "America/Mexico_City";

describe("rebuilding the index history after a bulk load", () => {
  let db: Kysely<Database>;
  let calculator: PhenomenonIndexCalculator;
  let requests: PhenomenonIndexRebuildRequests;
  let rebuilder: PhenomenonIndexRebuilder;
  let author: string;
  const queued: number[] = [];

  beforeAll(async () => {
    db = createDatabase(await createIsolatedDatabase("index_history_rebuild"));
    const transactions = new TransactionManager(db);
    const scheduler = {
      rebuildHistoryNow: (id: number) => {
        queued.push(id);
        return Promise.resolve();
      },
    } as unknown as PhenomenonIndexSchedulerPort;
    calculator = new PhenomenonIndexCalculator(transactions);
    requests = new PhenomenonIndexRebuildRequests(transactions, scheduler);
    rebuilder = new PhenomenonIndexRebuilder(transactions, scheduler);
    await seedPartition(db);
    author = await createAuthor(db);
  });

  afterAll(async () => {
    await db.destroy();
  });

  /** The day `n` days ago in the metropolitan area, as YYYY-MM-DD. */
  const daysAgo = async (n: number) => {
    const { rows } = await sql<{ day: string }>`SELECT ((now() AT TIME ZONE ${timeZone})::date - ${n}::integer)::text AS day`.execute(db);
    return (rows[0] as { day: string }).day;
  };

  /** A published phenomenon with a first computation, so that a load of past reports asks for a rebuild. */
  const computed = async (options?: Parameters<typeof insertPhenomenon>[2]) => {
    const id = await insertPhenomenon(db, count, options);
    await calculator.recompute(id);
    return id;
  };

  /** A bulk load of these reports: one in a region on a day each. */
  const load = async (phenomenonId: number, reports: [regionId: number, occurredOn: string][]) => {
    const { id } = await db
      .insertInto("incident_report_load")
      .values({ phenomenon_id: phenomenonId, account_id: author, file_hash: randomUUID(), report_count: reports.length })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("incident_report")
      .values(
        reports.map(([regionId, occurredOn]) => ({
          phenomenon_id: phenomenonId,
          region_id: regionId,
          author_account_id: author,
          occurred_on: occurredOn,
          characteristic_values: JSON.stringify({ victims: 1 }),
          load_id: id,
        })),
      )
      .execute();
    return reports.map(([, occurredOn]) => occurredOn).reduce((earliest, day) => (day < earliest ? day : earliest));
  };

  const requestOf = async (phenomenonId: number) => {
    const { rows } = await sql<{ from_date: string; started_at: Date | null }>`
      SELECT from_date::text AS from_date, started_at FROM phenomenon_index_rebuild_request WHERE phenomenon_id = ${phenomenonId}
    `.execute(db);
    return rows[0];
  };

  const snapshotsOf = (phenomenonId: number) =>
    db
      .selectFrom("phenomenon_index_snapshot")
      .select(["computed_at", "region_ids", "index_values", "rebuilt"])
      .where("phenomenon_id", "=", phenomenonId)
      .orderBy("computed_at")
      .execute();

  describe("asking for it", () => {
    it("asks for nothing while the phenomenon has no computation, or when the reports are about today", async () => {
      const never = await insertPhenomenon(db, count);
      expect(await requests.request(never, await daysAgo(3))).toBe(false);

      const id = await computed();
      expect(await requests.request(id, await daysAgo(0))).toBe(false);
      expect(await requestOf(id)).toBeUndefined();
    });

    it("keeps the earliest day when several loads ask, and queues each time", async () => {
      const id = await computed();
      queued.length = 0;

      expect(await requests.request(id, await daysAgo(5))).toBe(true);
      expect(await requests.request(id, await daysAgo(10))).toBe(true);
      expect(await requests.request(id, await daysAgo(3))).toBe(true);

      expect((await requestOf(id))?.from_date).toBe(await daysAgo(10));
      expect(queued).toEqual([id, id, id]);
    });

    it("goes back one year at most", async () => {
      const id = await computed();
      await requests.request(id, await daysAgo(500));
      expect((await requestOf(id))?.from_date).toBe(await daysAgo(365));
    });
  });

  describe("replaying the history", () => {
    it("shows each report from the end of its day, and leaves the index where the live computation puts it", async () => {
      const id = await computed();
      const first = await daysAgo(3);
      const second = await daysAgo(2);
      const from = await load(id, [[1, first], [1, first], [2, second]]);
      await requests.request(id, from);

      expect(await rebuilder.rebuild(id)).toBe("rebuilt");

      const snapshots = await snapshotsOf(id);
      const endOfFirst = startOfDay(await daysAgo(2), timeZone);
      const endOfSecond = startOfDay(await daysAgo(1), timeZone);
      const before = snapshots.filter((snapshot) => snapshot.computed_at < endOfFirst);
      const between = snapshots.filter((snapshot) => snapshot.computed_at >= endOfFirst && snapshot.computed_at < endOfSecond);
      expect(before.length).toBeGreaterThan(0);
      expect(before.every((snapshot) => snapshot.index_values.every((value) => value === 0))).toBe(true);
      expect(between.every((snapshot) => snapshot.index_values.join() === "2,0,0,0")).toBe(true);
      expect(snapshots.at(-1)?.index_values).toEqual([2, 1, 0, 0]);
      expect(snapshots.every((snapshot) => snapshot.rebuilt)).toBe(true);

      const rebuilt = await indexOf(db, id);
      expect(rebuilt).toEqual({ 1: 2, 2: 1, 3: 0, 4: 0 });
      expect(await requestOf(id)).toBeUndefined();
      // The live computation, from every report, agrees.
      await calculator.recompute(id);
      expect(await indexOf(db, id)).toEqual(rebuilt);
    }, 60_000);

    it("starts the history at the first snapshot it wrote, before the phenomenon's last change", async () => {
      const id = await computed();
      const from = await load(id, [[1, await daysAgo(3)]]);
      await requests.request(id, from);
      await rebuilder.rebuild(id);

      const window = await indexHistoryWindow(db, id, { includeUnpublished: false });
      const first = (await snapshotsOf(id))[0];
      expect(window?.since).toEqual(first?.computed_at);
      const { updated_at: updatedAt } = await db.selectFrom("phenomenon").select("updated_at").where("id", "=", id).executeTakeFirstOrThrow();
      expect(window?.since.getTime()).toBeLessThan(updatedAt.getTime());
    }, 60_000);

    it("counts a report older than the one year back in the first step", async () => {
      const id = await computed();
      const from = await load(id, [[1, await daysAgo(500)]]);
      await requests.request(id, from);
      await rebuilder.rebuild(id);

      const snapshots = await snapshotsOf(id);
      expect(snapshots[0]?.computed_at).toEqual(startOfDay(await daysAgo(364), timeZone));
      expect(snapshots[0]?.index_values).toEqual([1, 0, 0, 0]);
      // One snapshot per day before the last 7 days.
      const cutoff = startOfDay(await daysAgo(7), timeZone);
      expect(snapshots.filter((snapshot) => snapshot.computed_at < cutoff).length).toBeLessThanOrEqual(365);
    }, 180_000);

    it("blends a smoothed index step by step, counting each report once", async () => {
      const id = await computed({ indexSmoothing: { halfLifeMinutes: 1440, restValue: 0 } });
      const day = await daysAgo(3);
      await requests.request(id, await load(id, [[1, day], [1, day], [1, day], [1, day]]));
      await rebuilder.rebuild(id);

      const snapshots = await snapshotsOf(id);
      const at = startOfDay(await daysAgo(2), timeZone);
      const counted = snapshots.find((snapshot) => snapshot.computed_at.getTime() === at.getTime());
      // The step before is an hour earlier: a share of 0.5 ** (60 / 1440) of the previous value stays.
      expect(counted?.index_values[0]).toBeCloseTo(4 * (1 - 0.5 ** (60 / 1440)), 6);
      const after = snapshots.filter((snapshot) => snapshot.computed_at > at);
      expect(after.every((snapshot, index) => index === 0 || (snapshot.index_values[0] as number) < (after[index - 1]?.index_values[0] as number))).toBe(true);
      expect((await indexOf(db, id))[1]).toBeCloseTo(snapshots.at(-1)?.index_values[0] as number, 6);
      expect((await computationOf(db, id))?.last_report_id).not.toBeNull();
    }, 60_000);

    /** The daily snapshots, before the last 7 days, as day-end instant and values. */
    const dailyOf = async (phenomenonId: number) => {
      const cutoff = startOfDay(await daysAgo(7), timeZone);
      return (await snapshotsOf(phenomenonId)).filter((snapshot) => snapshot.computed_at < cutoff).map((snapshot) => [snapshot.computed_at.getTime(), snapshot.index_values] as const);
    };

    it("rebuilds file by file the same history as all the files at once, with no day missing", async () => {
      const smoothing = { indexSmoothing: { halfLifeMinutes: 1440, restValue: 0 } };
      const first: [number, string][] = [[1, await daysAgo(20)], [1, await daysAgo(20)], [1, await daysAgo(20)], [2, await daysAgo(18)]];
      const second: [number, string][] = [[1, await daysAgo(12)], [2, await daysAgo(12)], [2, await daysAgo(10)]];

      const byFile = await computed(smoothing);
      await requests.request(byFile, await load(byFile, first));
      await rebuilder.rebuild(byFile);
      await requests.request(byFile, await load(byFile, second));
      await rebuilder.rebuild(byFile);

      // Both loads before the rebuild runs: one rebuild from the earliest day.
      const atOnce = await computed(smoothing);
      await requests.request(atOnce, await load(atOnce, first));
      await requests.request(atOnce, await load(atOnce, second));
      await rebuilder.rebuild(atOnce);

      const expected = await dailyOf(atOnce);
      const actual = await dailyOf(byFile);
      expect(actual.map(([at]) => at)).toEqual(expected.map(([at]) => at));
      actual.forEach(([, values], step) => values.forEach((value, region) => expect(value).toBeCloseTo(expected[step]?.[1][region] as number, 9)));
      // One snapshot at the end of every day, from the first file's day to the last 7 days.
      const days = actual.map(([at]) => at);
      expect(days.every((at, index) => index === 0 || Math.round((at - (days[index - 1] as number)) / 3_600_000) <= 25)).toBe(true);
    }, 120_000);

    it("starts from nothing at the limit one year back, so that a report older than it still counts", async () => {
      const id = await computed({ indexSmoothing: { halfLifeMinutes: 1440, restValue: 0 } });
      // A history that already reaches further back than a year, under the current stamps.
      const computation = await computationOf(db, id);
      await db
        .insertInto("phenomenon_index_snapshot")
        .values({
          phenomenon_id: id,
          computed_at: startOfDay(await daysAgo(400), timeZone),
          phenomenon_revision: computation?.phenomenon_revision as number,
          partition_version: computation?.partition_version as number,
          weighting_key: computation?.weighting_key ?? null,
          region_ids: [1, 2, 3, 4],
          index_values: [0, 0, 0, 0],
        })
        .execute();

      await requests.request(id, await load(id, [[1, await daysAgo(500)]]));
      await rebuilder.rebuild(id);

      const limit = startOfDay(await daysAgo(364), timeZone);
      const first = (await snapshotsOf(id)).find((snapshot) => snapshot.computed_at.getTime() === limit.getTime());
      expect(first?.index_values).toEqual([1, 0, 0, 0]);
    }, 180_000);

    it("starts from nothing again when the history before the date was made under another revision", async () => {
      const id = await computed({ indexSmoothing: { halfLifeMinutes: 1440, restValue: 0 } });
      await requests.request(id, await load(id, [[1, await daysAgo(20)], [1, await daysAgo(20)]]));
      await rebuilder.rebuild(id);
      await db.updateTable("phenomenon").set((eb) => ({ revision: eb("revision", "+", 1), map_revision: eb("revision", "+", 1) })).where("id", "=", id).execute();
      await calculator.recompute(id);

      await requests.request(id, await load(id, [[1, await daysAgo(12)]]));
      expect(await rebuilder.rebuild(id)).toBe("rebuilt");

      // The first step counts the three reports at once, as nothing before it can be built on.
      const step = startOfDay(await daysAgo(11), timeZone);
      const first = (await snapshotsOf(id)).find((snapshot) => snapshot.computed_at.getTime() === step.getTime());
      expect(first?.index_values[0]).toBe(3);
    }, 60_000);
  });

  describe("while it runs", () => {
    it("asks again and writes nothing when the phenomenon changes meanwhile", async () => {
      const id = await computed();
      await requests.request(id, await load(id, [[1, await daysAgo(3)]]));
      queued.length = 0;
      const snapshotsBefore = await snapshotsOf(id);
      const replay = (rebuilder as unknown as { replay: (...args: unknown[]) => Promise<unknown> }).replay.bind(rebuilder);
      const spy = vi.spyOn(rebuilder as unknown as { replay: (...args: unknown[]) => Promise<unknown> }, "replay").mockImplementationOnce(async (...args) => {
        const result = await replay(...args);
        await db.updateTable("phenomenon").set({ revision: 3, map_revision: 3 }).where("id", "=", id).execute();
        return result;
      });

      expect(await rebuilder.rebuild(id)).toBe("requeued");
      spy.mockRestore();

      expect(queued).toEqual([id]);
      expect((await requestOf(id))?.started_at).toBeNull();
      expect(await snapshotsOf(id)).toEqual(snapshotsBefore);

      // The next job rebuilds over the new revision.
      expect(await rebuilder.rebuild(id)).toBe("rebuilt");
      expect((await snapshotsOf(id)).every((snapshot) => snapshot.rebuilt)).toBe(true);
    }, 60_000);

    it("goes on when only the formal complaint changes meanwhile, since the map is the same", async () => {
      const id = await computed();
      await requests.request(id, await load(id, [[1, await daysAgo(3)]]));
      queued.length = 0;
      const replay = (rebuilder as unknown as { replay: (...args: unknown[]) => Promise<unknown> }).replay.bind(rebuilder);
      const spy = vi.spyOn(rebuilder as unknown as { replay: (...args: unknown[]) => Promise<unknown> }, "replay").mockImplementationOnce(async (...args) => {
        const result = await replay(...args);
        await db.updateTable("phenomenon").set({ revision: 3 }).where("id", "=", id).execute();
        return result;
      });

      expect(await rebuilder.rebuild(id)).toBe("rebuilt");
      spy.mockRestore();

      expect(queued).toEqual([]);
      expect((await snapshotsOf(id)).every((snapshot) => snapshot.rebuilt)).toBe(true);
    }, 60_000);

    it("keeps the request of a load that arrives meanwhile, and queues it", async () => {
      const id = await computed();
      await requests.request(id, await load(id, [[1, await daysAgo(3)]]));
      queued.length = 0;
      const replay = (rebuilder as unknown as { replay: (...args: unknown[]) => Promise<unknown> }).replay.bind(rebuilder);
      const spy = vi.spyOn(rebuilder as unknown as { replay: (...args: unknown[]) => Promise<unknown> }, "replay").mockImplementationOnce(async (...args) => {
        const result = await replay(...args);
        await requests.request(id, await load(id, [[2, await daysAgo(4)]]));
        return result;
      });

      expect(await rebuilder.rebuild(id)).toBe("rebuilt");
      spy.mockRestore();

      // The second load asked from an earlier day than the first; both asked to queue.
      expect(queued).toEqual([id, id]);
      expect((await requestOf(id))?.from_date).toBe(await daysAgo(4));
      expect((await requestOf(id))?.started_at).toBeNull();
      expect(await rebuilder.rebuild(id)).toBe("rebuilt");
      expect(await requestOf(id)).toBeUndefined();
      expect(await indexOf(db, id)).toEqual({ 1: 1, 2: 1, 3: 0, 4: 0 });
    }, 120_000);

    it("does nothing when there is no request", async () => {
      const id = await computed();
      expect(await rebuilder.rebuild(id)).toBe("nothing");
    });
  });
});
