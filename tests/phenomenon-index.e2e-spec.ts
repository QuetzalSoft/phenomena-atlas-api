import { type Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../src/libs/db/database.js";
import { TransactionManager } from "../src/libs/db/transaction-manager.js";
import { PhenomenonIndexCalculator, phenomenonIndexLockSpace } from "../src/modules/phenomenon/database/phenomenon-index.calculator.js";
import { PhenomenonIndexHistory } from "../src/modules/phenomenon/database/phenomenon-index-history.js";
import type { IndexComputationOutcome } from "../src/modules/phenomenon/database/phenomenon-index.calculator.port.js";
import { PhenomenonReader } from "../src/modules/phenomenon/database/phenomenon.reader.js";
import { weightingKey } from "../src/modules/phenomenon/database/weighting-expression.sql.js";
import type { WeightingExpression } from "../src/modules/phenomenon/domain/weighting-expression.js";
import { createIsolatedDatabase } from "./support/database.js";
import {
  armed,
  computationOf as computationIn,
  count,
  createAuthor,
  elapse,
  fileReports,
  indexOf as indexIn,
  insertPhenomenon,
  number,
  of,
  operation,
  population,
  seedPartition,
  square,
  victims,
  weapon,
} from "./support/phenomenon-index.js";

describe("computing a phenomenon's index", () => {
  let db: Kysely<Database>;
  // A second pool, so that a second connection can watch or block the first.
  let other: Kysely<Database>;
  let transactions: TransactionManager;
  let calculator: PhenomenonIndexCalculator;
  let author: string;

  beforeAll(async () => {
    const databaseUrl = await createIsolatedDatabase("phenomenon_index");
    db = createDatabase(databaseUrl);
    other = createDatabase(databaseUrl);
    transactions = new TransactionManager(db);
    calculator = new PhenomenonIndexCalculator(transactions);
    await seedPartition(db);
    author = await createAuthor(db);
  });

  afterAll(async () => {
    await other.destroy();
    await db.destroy();
  });

  const phenomenon = (weightingFunction: WeightingExpression, options?: Parameters<typeof insertPhenomenon>[2]) =>
    insertPhenomenon(db, weightingFunction, options);
  const file = (phenomenonId: number, reports: Parameters<typeof fileReports>[3], into = db) => fileReports(into, author, phenomenonId, reports);
  const indexOf = (phenomenonId: number, from = db) => indexIn(from, phenomenonId);
  const computationOf = (phenomenonId: number) => computationIn(db, phenomenonId);

  it("gives every current region a row: count and sum are 0 where there are no reports, the mean is NULL", async () => {
    const counted = await phenomenon(count);
    const summed = await phenomenon(of("sum", "victims"));
    const averaged = await phenomenon(of("mean", "victims"));
    for (const id of [counted, summed, averaged]) {
      await file(id, [
        [1, { victims: 2 }],
        [1, { victims: 3 }],
      ]);
      expect(await calculator.recompute(id)).toBe("computed");
    }

    expect(await indexOf(counted)).toEqual({ 1: 2, 2: 0, 3: 0, 4: 0 });
    expect(await indexOf(summed)).toEqual({ 1: 5, 2: 0, 3: 0, 4: 0 });
    expect(await indexOf(averaged)).toEqual({ 1: 2.5, 2: null, 3: null, 4: null });
  });

  // The weighting function's SQL runs against Postgres in the tests below, for every kind of
  // value and node; weighting-expression.sql.spec.ts only checks the text it generates.

  it("counts yes as 1 and no as 0, and leaves a report without a value out of the sum and the mean", async () => {
    const summed = await phenomenon(of("sum", "armed"), { characteristics: [armed] });
    const averaged = await phenomenon(of("mean", "armed"), { characteristics: [armed] });
    for (const id of [summed, averaged]) {
      await file(id, [
        [1, { armed: true }],
        [1, { armed: false }],
        [1, {}],
        [2, {}],
      ]);
      expect(await calculator.recompute(id)).toBe("computed");
    }

    expect(await indexOf(summed)).toEqual({ 1: 1, 2: 0, 3: 0, 4: 0 });
    expect(await indexOf(averaged)).toEqual({ 1: 0.5, 2: null, 3: null, 4: null });
  });

  it("weighs a category option by its current weight, retired options included, and an unknown option as no value", async () => {
    const id = await phenomenon(of("sum", "weapon"), { characteristics: [weapon] });
    await file(id, [
      [1, { weapon: "gun" }],
      [1, { weapon: "knife" }],
      [2, { weapon: "fists" }],
      [3, { weapon: "spoon" }],
      [3, {}],
    ]);

    expect(await calculator.recompute(id)).toBe("computed");
    expect(await indexOf(id)).toEqual({ 1: 7, 2: 1, 3: 0, 4: 0 });

    // Reweighing an option changes what its past reports count for.
    const reweighed = { ...weapon, options: weapon.options.map((option) => (option.key === "knife" ? { ...option, weight: 3 } : option)) };
    await db.updateTable("phenomenon").set({ characteristics: JSON.stringify([reweighed]) }).where("id", "=", id).execute();
    await calculator.recompute(id);
    expect(await indexOf(id)).toEqual({ 1: 8, 2: 1, 3: 0, 4: 0 });
  });

  it("takes the minimum and the maximum of a number, NULL where there are no reports", async () => {
    const smallest = await phenomenon(of("min", "victims"));
    const largest = await phenomenon(of("max", "victims"));
    for (const id of [smallest, largest]) {
      await file(id, [
        [1, { victims: 4 }],
        [1, { victims: 2 }],
        [1, { victims: 7 }],
        [4, { victims: 1 }],
      ]);
      expect(await calculator.recompute(id)).toBe("computed");
    }

    expect(await indexOf(smallest)).toEqual({ 1: 2, 2: null, 3: null, 4: 1 });
    expect(await indexOf(largest)).toEqual({ 1: 7, 2: null, 3: null, 4: 1 });
  });

  it("evaluates a tree of every operator: ((sum - count) * 10 + 1) / population", async () => {
    const id = await phenomenon(
      operation(
        "divide",
        operation("add", operation("multiply", operation("subtract", of("sum", "victims"), count), number(10)), number(1)),
        population,
      ),
      { characteristics: [victims] },
    );
    await file(id, [
      [1, { victims: 2 }],
      [1, { victims: 3 }],
    ]);

    expect(await calculator.recompute(id)).toBe("computed");
    // Centro: ((5 - 2) * 10 + 1) / 100. Norte and Oeste: 1 over their population. Vacío has none.
    expect(await indexOf(id)).toEqual({ 1: 0.31, 2: 0.02, 3: null, 4: 0.05 });
  });

  it("gives no index where the function divides by a population of 0", async () => {
    const id = await phenomenon({ kind: "operation", operator: "divide", left: count, right: { kind: "population" } });
    await file(id, [
      [1, {}],
      [1, {}],
      [3, {}],
    ]);

    await calculator.recompute(id);

    expect(await indexOf(id)).toEqual({ 1: 0.02, 2: 0, 3: null, 4: 0 });
  });

  it("records when the computation started, and the revision and partition version it used", async () => {
    const id = await phenomenon(count, { revision: 7 });

    const startedAt = await transactions.run(async () => {
      const { rows } = await sql<{ now: Date }>`SELECT now()`.execute(transactions.connection);
      await calculator.recompute(id);
      return rows[0]?.now;
    });

    expect(await computationOf(id)).toEqual({
      phenomenon_id: id,
      computed_at: startedAt,
      phenomenon_revision: 7,
      partition_version: 1,
      last_report_id: null,
      weighting_key: weightingKey(count, [victims]),
    });
  });

  it("replaces the previous values when it computes again", async () => {
    const id = await phenomenon(count);
    await file(id, [[1, {}]]);
    await calculator.recompute(id);
    await file(id, [[2, {}]]);

    await calculator.recompute(id);

    expect(await indexOf(id)).toEqual({ 1: 1, 2: 1, 3: 0, 4: 0 });
    // One row per current region: nothing left over from the first computation.
    const { rows } = await db
      .selectFrom("phenomenon_index")
      .select((eb) => eb.fn.countAll<string>().as("rows"))
      .where("phenomenon_id", "=", id)
      .executeTakeFirstOrThrow();
    expect(rows).toBe("4");
  });

  it("leaves a draft or an archived phenomenon alone", async () => {
    for (const status of ["draft", "archived"] as const) {
      const id = await phenomenon(count, { status });
      await file(id, [[1, {}]]);

      expect(await calculator.recompute(id)).toBe("skipped");

      expect(await computationOf(id)).toBeUndefined();
      expect(await indexOf(id)).toEqual({});
    }
  });

  it("waits while another connection holds the phenomenon's lock, then computes", async () => {
    const id = await phenomenon(count);
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked = () => {};
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const holder = other.transaction().execute(async (transaction) => {
      await sql`SELECT pg_advisory_xact_lock(${phenomenonIndexLockSpace}::integer, ${id}::integer)`.execute(transaction);
      locked();
      await released;
    });

    let computing: Promise<IndexComputationOutcome> | undefined;
    try {
      await isLocked;
      computing = calculator.recompute(id);
      let settled = false;
      void computing.then(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);
      expect(await computationOf(id)).toBeUndefined();
    } finally {
      release();
      await holder;
    }
    expect(await computing).toBe("computed");
  });

  it("lets other connections see the previous values, complete, until the new computation commits", async () => {
    const id = await phenomenon(count);
    await file(id, [[1, {}]]);
    await calculator.recompute(id);
    const previous = { 1: 1, 2: 0, 3: 0, 4: 0 };

    await transactions.run(async () => {
      await file(id, [[2, {}]], transactions.connection);
      await calculator.recompute(id);
      expect(await indexOf(id, transactions.connection)).toEqual({ 1: 1, 2: 1, 3: 0, 4: 0 });

      expect(await indexOf(id, other)).toEqual(previous);
    });

    expect(await indexOf(id, other)).toEqual({ 1: 1, 2: 1, 3: 0, 4: 0 });
  });

  it("keeps the previous computation when the new one fails part way", async () => {
    const id = await phenomenon(of("sum", "victims"));
    await file(id, [[1, { victims: 4 }]]);
    await calculator.recompute(id);
    const previous = await computationOf(id);

    // A value the database cannot read as a number makes the INSERT fail, after the old
    // values were deleted and the computation row was rewritten.
    await file(id, [[1, { victims: "many" }]]);
    await expect(calculator.recompute(id)).rejects.toThrow(/double precision/);

    expect(await indexOf(id)).toEqual({ 1: 4, 2: 0, 3: 0, 4: 0 });
    expect(await computationOf(id)).toEqual(previous);
  });

  describe("when smoothed", () => {
    /** Half of the previous index is kept per hour. */
    const hourly = { halfLifeMinutes: 60, restValue: 0 };
    /** Changes the phenomenon as an admin's change would, growing its revision. */
    const change = (
      id: number,
      set: {
        name?: string;
        weighting_function?: string;
        index_half_life_minutes?: number | null;
        index_rest_value?: number | null;
        notification_threshold?: number | null;
        notification_window_minutes?: number | null;
        notification_floor_stop?: number | null;
      },
    ) =>
      db
        .updateTable("phenomenon")
        .set((eb) => ({ ...set, revision: eb("revision", "+", 1), map_revision: eb("revision", "+", 1) }))
        .where("id", "=", id)
        .execute();
    /**
     * The index rounded, since a computation measures the time since the previous one to the
     * microsecond, and the tests take a few milliseconds besides the time they make elapse.
     */
    const smoothedIndexOf = async (id: number) =>
      Object.fromEntries(Object.entries(await indexOf(id)).map(([region, value]) => [region, value === null ? null : Number(value.toFixed(4))]));

    it("blends the values from the reports filed since the previous computation with the previous values", async () => {
      const id = await phenomenon(count, { indexSmoothing: hourly });
      await file(id, [
        [1, {}],
        [1, {}],
        [4, {}],
      ]);
      // The first computation reads every report.
      expect(await calculator.recompute(id)).toBe("computed");
      expect(await indexOf(id)).toEqual({ 1: 2, 2: 0, 3: 0, 4: 1 });

      await file(id, [
        [1, {}],
        [2, {}],
        [2, {}],
        [2, {}],
        [2, {}],
      ]);
      await elapse(db, id, 60);
      expect(await calculator.recompute(id)).toBe("computed");
      // One half-life later: half of the count of the new reports, half of the previous value.
      expect(await smoothedIndexOf(id)).toEqual({ 1: 1.5, 2: 2, 3: 0, 4: 0.5 });

      // With no new reports, a count decays towards 0.
      await elapse(db, id, 60);
      await calculator.recompute(id);
      expect(await smoothedIndexOf(id)).toEqual({ 1: 0.75, 2: 1, 3: 0, 4: 0.25 });
    });

    it("keeps half of the previous index per half-life, however many computations it took", async () => {
      const once = await phenomenon(count, { indexSmoothing: hourly });
      const often = await phenomenon(count, { indexSmoothing: hourly });
      for (const id of [once, often]) {
        await file(id, [[1, {}]]);
        await calculator.recompute(id);
      }

      await elapse(db, once, 60);
      await calculator.recompute(once);
      for (let run = 0; run < 4; run += 1) {
        await elapse(db, often, 15);
        await calculator.recompute(often);
      }
      expect((await smoothedIndexOf(once))[1]).toBe(0.5);
      expect((await smoothedIndexOf(often))[1]).toBe(0.5);

      // A computation that comes late, as after the worker was down, catches up at once.
      await elapse(db, once, 180);
      await calculator.recompute(once);
      expect((await smoothedIndexOf(once))[1]).toBe(0.0625);
    });

    it("catches up after more half-lives than a double can halve, keeping nothing of the previous index", async () => {
      const id = await phenomenon(count, { indexSmoothing: { halfLifeMinutes: 5, restValue: 0 } });
      await file(id, [[1, {}]]);
      await calculator.recompute(id);

      // Five days are 1440 half-lives of 5 minutes: 0.5 to that power is below the smallest double.
      await elapse(db, id, 5 * 24 * 60);
      expect(await calculator.recompute(id)).toBe("computed");
      expect(await indexOf(id)).toEqual({ 1: 0, 2: 0, 3: 0, 4: 0 });
    });

    it("goes on from a previous index that decayed almost to nothing, towards the rest value", async () => {
      const id = await phenomenon(of("mean", "victims"), { indexSmoothing: { halfLifeMinutes: 5, restValue: 2 } });
      await file(id, [[1, { victims: 4 }]]);
      await calculator.recompute(id);
      // What an index left without reports for days decays to, as found in a real database.
      await db.updateTable("phenomenon_index").set({ value: 8e-323 }).where("phenomenon_id", "=", id).where("region_id", "=", 1).execute();

      // A day is 288 half-lives: the share kept times that value is below the smallest double.
      await elapse(db, id, 24 * 60);
      expect(await calculator.recompute(id)).toBe("computed");
      // Region 1 has no new report, so it reaches the rest value; the others never had a value.
      expect(await indexOf(id)).toEqual({ 1: 2, 2: null, 3: null, 4: null });
    });

    it("drifts towards the rest value where the new value is undefined, and takes the new one where the previous one was", async () => {
      const id = await phenomenon(of("mean", "victims"), { indexSmoothing: { halfLifeMinutes: 60, restValue: 2 } });
      await file(id, [[1, { victims: 4 }]]);
      await calculator.recompute(id);
      expect(await indexOf(id)).toEqual({ 1: 4, 2: null, 3: null, 4: null });

      // Two half-lives: a quarter of the previous value is kept.
      await file(id, [[2, { victims: 8 }]]);
      await elapse(db, id, 120);
      await calculator.recompute(id);
      // Region 1 has no new report, so it moves from 4 towards 2; region 2 had no value, so it
      // takes the new one; regions 3 and 4 never had a report and stay without index.
      expect(await smoothedIndexOf(id)).toEqual({ 1: 2.5, 2: 8, 3: null, 4: null });

      await file(id, [[1, { victims: 0 }]]);
      await elapse(db, id, 120);
      await calculator.recompute(id);
      // 75% of the new mean, 0, and 25% of the previous one; region 2 drifts towards 2.
      expect(await smoothedIndexOf(id)).toEqual({ 1: 0.625, 2: 3.5, 3: null, 4: null });
    });

    it("only records the new revision when a change leaves the weighting function and characteristics alone", async () => {
      const id = await phenomenon(count, { indexSmoothing: hourly });
      await file(id, [
        [1, {}],
        [1, {}],
      ]);
      await calculator.recompute(id);
      await file(id, [[1, {}]]);
      await elapse(db, id, 60);
      await calculator.recompute(id);
      expect(await smoothedIndexOf(id)).toEqual({ 1: 1.5, 2: 0, 3: 0, 4: 0 });
      const before = await computationOf(id);

      await change(id, { name: "Renamed" });
      expect(await calculator.recompute(id)).toBe("recorded");
      await change(id, { index_half_life_minutes: 30, index_rest_value: 1 });
      expect(await calculator.recompute(id)).toBe("recorded");

      expect(await smoothedIndexOf(id)).toEqual({ 1: 1.5, 2: 0, 3: 0, 4: 0 });
      // Recording a revision leaves when it was computed alone, so the time is still measured from it.
      expect(await computationOf(id)).toEqual({ ...before, phenomenon_revision: 4 });
      expect(await calculator.findOutdated()).not.toContain(id);

      // The next run goes on smoothing, with the new half-life: two half-lives keep a quarter.
      // A count over no reports is 0, not undefined, so the rest value does not apply to it.
      await file(id, [[1, {}]]);
      await elapse(db, id, 60);
      expect(await calculator.recompute(id)).toBe("computed");
      expect(await smoothedIndexOf(id)).toEqual({ 1: 0.75 * 1 + 0.25 * 1.5, 2: 0, 3: 0, 4: 0 });
    });

    it("only records the new revision when the notification settings change, so editing them does not restart it", async () => {
      const id = await phenomenon(count, { indexSmoothing: hourly });
      await file(id, [
        [1, {}],
        [1, {}],
      ]);
      await calculator.recompute(id);
      await file(id, [[1, {}]]);
      await elapse(db, id, 60);
      await calculator.recompute(id);
      expect(await smoothedIndexOf(id)).toEqual({ 1: 1.5, 2: 0, 3: 0, 4: 0 });
      const before = await computationOf(id);

      // Turned on, changed and turned off, as ADR 0029 lets an admin do.
      await change(id, { notification_threshold: 0.5, notification_window_minutes: 120, notification_floor_stop: 1 });
      expect(await calculator.recompute(id)).toBe("recorded");
      await change(id, { notification_threshold: 2, notification_window_minutes: 1440, notification_floor_stop: null });
      expect(await calculator.recompute(id)).toBe("recorded");
      await change(id, { notification_threshold: null, notification_window_minutes: null });
      expect(await calculator.recompute(id)).toBe("recorded");

      expect(await smoothedIndexOf(id)).toEqual({ 1: 1.5, 2: 0, 3: 0, 4: 0 });
      // Same weighting key and last report: the next run goes on smoothing from here.
      expect(await computationOf(id)).toEqual({ ...before, phenomenon_revision: 5 });
    });

    it("computes from every report again when the weighting function changes", async () => {
      const id = await phenomenon(count, { indexSmoothing: hourly });
      await file(id, [
        [1, {}],
        [1, {}],
      ]);
      await calculator.recompute(id);
      await file(id, [[1, {}]]);
      await elapse(db, id, 60);
      await calculator.recompute(id);
      expect(await smoothedIndexOf(id)).toEqual({ 1: 1.5, 2: 0, 3: 0, 4: 0 });

      await change(id, { weighting_function: JSON.stringify(operation("multiply", count, number(10))) });
      expect(await calculator.recompute(id)).toBe("computed");

      expect(await indexOf(id)).toEqual({ 1: 30, 2: 0, 3: 0, 4: 0 });
    });

    it("computes from every report when smoothing stops, and when the previous computation recorded no weighting key", async () => {
      const id = await phenomenon(count, { indexSmoothing: hourly });
      await file(id, [
        [1, {}],
        [1, {}],
      ]);
      await calculator.recompute(id);
      await file(id, [[1, {}]]);
      await elapse(db, id, 60);
      await calculator.recompute(id);
      expect(await smoothedIndexOf(id)).toEqual({ 1: 1.5, 2: 0, 3: 0, 4: 0 });

      // As a computation made before smoothing existed.
      await db.updateTable("phenomenon_index_computation").set({ weighting_key: null, last_report_id: null }).where("phenomenon_id", "=", id).execute();
      expect(await calculator.recompute(id)).toBe("computed");
      expect(await indexOf(id)).toEqual({ 1: 3, 2: 0, 3: 0, 4: 0 });

      await file(id, [[1, {}]]);
      await elapse(db, id, 60);
      await calculator.recompute(id);
      expect(await smoothedIndexOf(id)).toEqual({ 1: 2, 2: 0, 3: 0, 4: 0 });

      await change(id, { index_half_life_minutes: null, index_rest_value: null });
      expect(await calculator.recompute(id)).toBe("computed");
      expect(await indexOf(id)).toEqual({ 1: 4, 2: 0, 3: 0, 4: 0 });
    });

    it("waits for a report being filed, and counts it", async () => {
      const id = await phenomenon(count, { indexSmoothing: hourly });
      await calculator.recompute(id);
      await elapse(db, id, 60);
      const filer = new TransactionManager(other);
      const reader = new PhenomenonReader(filer);

      let release = () => {};
      const released = new Promise<void>((resolve) => (release = resolve));
      let inserted = () => {};
      const isInserted = new Promise<void>((resolve) => (inserted = resolve));
      // As the API files a report: the phenomenon is read for share, then the report inserted.
      const filing = filer.run(async () => {
        await reader.findShared(id);
        await file(id, [[1, {}]], filer.connection);
        inserted();
        await released;
      });

      let computing: Promise<IndexComputationOutcome> | undefined;
      try {
        await isInserted;
        computing = calculator.recompute(id);
        let settled = false;
        void computing.then(() => (settled = true));
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(settled).toBe(false);
      } finally {
        release();
        await filing;
      }
      expect(await computing).toBe("computed");
      expect(await smoothedIndexOf(id)).toEqual({ 1: 0.5, 2: 0, 3: 0, 4: 0 });
    });

    it("makes a report being filed wait for a computation under way", async () => {
      const id = await phenomenon(count, { indexSmoothing: hourly });
      const filer = new TransactionManager(other);
      const reader = new PhenomenonReader(filer);

      let read = false;
      let reading: Promise<void> | undefined;
      await transactions.run(async () => {
        await calculator.recompute(id);
        reading = filer.run(async () => {
          await reader.findShared(id);
          read = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(read).toBe(false);
      });
      await reading;
      expect(read).toBe(true);
    });
  });

  // Last: it changes the partition every test above computes over.
  it("counts the reports of a merged region in the region that absorbed it, and drops the retired region", async () => {
    const id = await phenomenon(count);
    // Its smoothing starts again from every report once the partition changes.
    const smoothed = await phenomenon(count, { indexSmoothing: { halfLifeMinutes: 60, restValue: 0 } });
    for (const each of [id, smoothed]) {
      await file(each, [
        [1, {}],
        [1, {}],
        [4, {}],
        [4, {}],
        [4, {}],
      ]);
      await calculator.recompute(each);
      expect(await indexOf(each)).toEqual({ 1: 2, 2: 0, 3: 0, 4: 3 });
    }
    await elapse(db, smoothed, 60);
    await calculator.recompute(smoothed);
    expect((await indexOf(smoothed))[4]).toBeCloseTo(1.5);

    // Version 2 merges Oeste into Centro: Centro grows west over Oeste's last shape, and
    // Norte only touches that shape at a corner.
    await db.transaction().execute(async (transaction) => {
      await sql`INSERT INTO partition_version (number) VALUES (2)`.execute(transaction);
      await sql`UPDATE region SET retired_in = 2 WHERE id = 4`.execute(transaction);
      await sql`UPDATE region_state SET valid_to = 2 WHERE region_id IN (1, 4) AND valid_to IS NULL`.execute(transaction);
      await sql`
        INSERT INTO region_state (region_id, valid_from, name, population, geometry)
        VALUES (1, 2, 'Centro', 120, ST_GeomFromText(${square(-103.41, 20.6, 0.02)}, 4326))
      `.execute(transaction);
    });

    for (const each of [id, smoothed]) {
      expect(await calculator.recompute(each)).toBe("computed");
      expect(await indexOf(each)).toEqual({ 1: 5, 2: 0, 3: 0 });
      expect(await computationOf(each)).toMatchObject({ partition_version: 2 });
    }
  });
});

describe("the index history", () => {
  let db: Kysely<Database>;
  let calculator: PhenomenonIndexCalculator;
  let history: PhenomenonIndexHistory;
  let author: string;

  beforeAll(async () => {
    db = createDatabase(await createIsolatedDatabase("phenomenon_index_history"));
    const transactions = new TransactionManager(db);
    calculator = new PhenomenonIndexCalculator(transactions);
    history = new PhenomenonIndexHistory(transactions);
    await seedPartition(db);
    author = await createAuthor(db);
  });

  afterAll(async () => {
    await db.destroy();
  });

  const snapshotsOf = (phenomenonId: number) =>
    db
      .selectFrom("phenomenon_index_snapshot")
      .select(["computed_at", "phenomenon_revision", "partition_version", "region_ids", "index_values"])
      .where("phenomenon_id", "=", phenomenonId)
      .orderBy("id")
      .execute();

  it("saves every computation as a snapshot of the index it wrote, a region with no index as null", async () => {
    const id = await insertPhenomenon(db, operation("divide", count, population), { revision: 3 });
    await fileReports(db, author, id, [[1, { victims: 1 }]]);
    await calculator.recompute(id);
    await fileReports(db, author, id, [[2, { victims: 1 }]]);
    await calculator.recompute(id);

    const computation = await computationIn(db, id);
    const snapshots = await snapshotsOf(id);
    expect(snapshots).toEqual([
      { computed_at: expect.any(Date) as Date, phenomenon_revision: 3, partition_version: 1, region_ids: [1, 2, 3, 4], index_values: [0.01, 0, null, 0] },
      { computed_at: computation!.computed_at, phenomenon_revision: 3, partition_version: 1, region_ids: [1, 2, 3, 4], index_values: [0.01, 0.02, null, 0] },
    ]);
  });

  it("saves a smoothed computation as it left the index, and nothing when a run only records a new revision", async () => {
    const id = await insertPhenomenon(db, count, { indexSmoothing: { halfLifeMinutes: 60, restValue: 0 } });
    await fileReports(db, author, id, [[1, {}], [1, {}]]);
    await calculator.recompute(id);
    await fileReports(db, author, id, [[1, {}]]);
    await elapse(db, id, 60);
    await calculator.recompute(id);
    await db.updateTable("phenomenon").set({ name: "Renamed", revision: 3, map_revision: 3 }).where("id", "=", id).execute();
    expect(await calculator.recompute(id)).toBe("recorded");

    // Rounded: the second one measures the time since the first to the microsecond.
    expect((await snapshotsOf(id)).map((snapshot) => snapshot.index_values.map((value) => (value === null ? null : Number(value.toFixed(4)))))).toEqual([
      [2, 0, 0, 0],
      [1.5, 0, 0, 0],
    ]);
  });

  it("keeps every snapshot of the last 7 days, and before that only the last of each day in Mexico City", async () => {
    const id = await insertPhenomenon(db, count);
    const at = async (...times: string[]) => {
      for (const time of times) {
        await db
          .insertInto("phenomenon_index_snapshot")
          .values({ phenomenon_id: id, computed_at: time, phenomenon_revision: 2, partition_version: 1, region_ids: [1], index_values: [0] })
          .execute();
      }
    };
    const day = (daysAgo: number, time: string) => {
      const date = new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
      // Noon in Mexico City is 18:00 UTC, so 05:30 UTC is still the day before there.
      return `${date}T${time}Z`;
    };
    await at(day(10, "15:00:00"), day(10, "20:00:00"), day(10, "05:30:00"), day(9, "18:00:00"), day(2, "10:00:00"), day(2, "16:00:00"));

    expect(await history.thin()).toBe(1);

    const kept = (await db.selectFrom("phenomenon_index_snapshot").select("computed_at").where("phenomenon_id", "=", id).orderBy("computed_at").execute()).map(
      (row) => row.computed_at.toISOString().replace(".000", ""),
    );
    // 10 days ago at 05:30 UTC is the day before in Mexico City, so it is the last of its own day.
    expect(kept).toEqual([day(10, "05:30:00"), day(10, "20:00:00"), day(9, "18:00:00"), day(2, "10:00:00"), day(2, "16:00:00")]);
    // Thinning again changes nothing.
    expect(await history.thin()).toBe(0);
  });

  it("goes when its phenomenon is deleted", async () => {
    const id = await insertPhenomenon(db, count);
    await calculator.recompute(id);
    await db.deleteFrom("phenomenon_index").where("phenomenon_id", "=", id).execute();
    await db.deleteFrom("phenomenon_index_computation").where("phenomenon_id", "=", id).execute();
    await db.deleteFrom("phenomenon").where("id", "=", id).execute();
    expect(await snapshotsOf(id)).toEqual([]);
  });
});

describe("computing a phenomenon's index before any partition exists", () => {
  let db: Kysely<Database>;

  beforeAll(async () => {
    db = createDatabase(await createIsolatedDatabase("phenomenon_index_without_partition"));
  });

  afterAll(async () => {
    await db.destroy();
  });

  it("leaves a published phenomenon without a computation, so that it is outdated once a partition exists", async () => {
    const id = await insertPhenomenon(db, count);

    expect(await new PhenomenonIndexCalculator(new TransactionManager(db)).recompute(id)).toBe("skipped");

    expect(await db.selectFrom("phenomenon_index_computation").selectAll().execute()).toEqual([]);
    expect(await db.selectFrom("phenomenon_index").selectAll().execute()).toEqual([]);
  });

  // Last: it loads the partition.
  it("finds nothing outdated until a partition is loaded, then every published phenomenon never computed", async () => {
    const id = await insertPhenomenon(db, count);
    const calculator = new PhenomenonIndexCalculator(new TransactionManager(db));

    expect(await calculator.findOutdated()).toEqual([]);

    await seedPartition(db);

    // This one and the one the test above left without a computation.
    expect(await calculator.findOutdated()).toHaveLength(2);
    expect(await calculator.findOutdated()).toContain(id);
    expect(await calculator.recompute(id)).toBe("computed");
    expect(await computationIn(db, id)).toBeDefined();
    expect(await calculator.findOutdated()).not.toContain(id);
  });
});
