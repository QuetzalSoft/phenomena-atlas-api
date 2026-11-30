import { type Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../src/libs/db/database.js";
import { TransactionManager } from "../src/libs/db/transaction-manager.js";
import { PhenomenonIndexCalculator, phenomenonIndexLockSpace } from "../src/modules/phenomenon/database/phenomenon-index.calculator.js";
import type { WeightingExpression } from "../src/modules/phenomenon/domain/weighting-expression.js";
import { createIsolatedDatabase } from "./support/database.js";
import {
  armed,
  computationOf as computationIn,
  count,
  createAuthor,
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

    expect(await computationOf(id)).toEqual({ phenomenon_id: id, computed_at: startedAt, phenomenon_revision: 7, partition_version: 1 });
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

    let computing: Promise<"computed" | "skipped"> | undefined;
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

  // Last: it changes the partition every test above computes over.
  it("counts the reports of a merged region in the region that absorbed it, and drops the retired region", async () => {
    const id = await phenomenon(count);
    await file(id, [
      [1, {}],
      [1, {}],
      [4, {}],
      [4, {}],
      [4, {}],
    ]);
    await calculator.recompute(id);
    expect(await indexOf(id)).toEqual({ 1: 2, 2: 0, 3: 0, 4: 3 });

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

    await calculator.recompute(id);

    expect(await indexOf(id)).toEqual({ 1: 5, 2: 0, 3: 0 });
    expect(await computationOf(id)).toMatchObject({ partition_version: 2 });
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
