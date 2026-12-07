import type { NestExpressApplication } from "@nestjs/platform-express";
import { type Kysely, sql } from "kysely";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Schemas } from "../src/libs/api/contract.js";
import { createDatabase, type Database } from "../src/libs/db/database.js";
import { TransactionManager } from "../src/libs/db/transaction-manager.js";
import { PhenomenonIndexCalculator } from "../src/modules/phenomenon/database/phenomenon-index.calculator.js";
import { signInAs } from "./support/accounts.js";
import { startTestApp } from "./support/app.js";
import { createIsolatedDatabase } from "./support/database.js";
import { count, createAuthor, fileReports, insertPhenomenon, operation, population, seedPartition } from "./support/phenomenon-index.js";

describe("reading a phenomenon's index", () => {
  let app: NestExpressApplication;
  let db: Kysely<Database>;
  let calculator: PhenomenonIndexCalculator;
  let admin: string;
  let analyst: string;
  let user: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const databaseUrl = await createIsolatedDatabase("phenomenon_index_reading");
    db = createDatabase(databaseUrl);
    calculator = new PhenomenonIndexCalculator(new TransactionManager(db));
    await seedPartition(db);
    app = await startTestApp({ DATABASE_URL: databaseUrl });
    [admin, analyst, user] = [
      await signInAs("grace", "admin", databaseUrl),
      await signInAs("bob", "analyst", databaseUrl),
      await signInAs("judy", "user", databaseUrl),
    ];
  });

  afterAll(async () => {
    await app.close();
    await db.destroy();
  });

  it("returns the last computation to anyone, a region with no index as null", async () => {
    // Reports per inhabitant: Vacío has a population of 0, so no index.
    const id = await insertPhenomenon(db, operation("divide", count, population), { revision: 4 });
    const author = await createAuthor(db, "index-reading-author");
    await fileReports(db, author, id, [
      [1, { victims: 1 }],
      [1, { victims: 2 }],
      [2, { victims: 1 }],
    ]);
    await calculator.recompute(id);

    for (const token of [undefined, user]) {
      const call = http().get(`/phenomena/${id}/index`);
      const response = await (token ? call.auth(token, { type: "bearer" }) : call).expect(200);
      expect(response.body).toEqual({
        phenomenonId: id,
        computedAt: expect.any(String) as string,
        phenomenonRevision: 4,
        partitionVersion: 1,
        regions: [
          { regionId: 1, value: 0.02 },
          { regionId: 2, value: 0.02 },
          { regionId: 3, value: null },
          { regionId: 4, value: 0 },
        ],
      });
    }
  });

  it("answers index_not_computed before the first computation", async () => {
    const id = await insertPhenomenon(db, count);
    const response = await http().get(`/phenomena/${id}/index`).expect(404);
    expect(response.body).toMatchObject({ code: "index_not_computed" });
  });

  it("hides a draft or an archived phenomenon from everyone but admins, as it hides the phenomenon", async () => {
    for (const status of ["draft", "archived"] as const) {
      const id = await insertPhenomenon(db, count, { status });
      for (const call of [http().get(`/phenomena/${id}/index`), http().get(`/phenomena/${id}/index`).auth(user, { type: "bearer" })]) {
        expect((await call.expect(404)).body).toMatchObject({ code: "phenomenon_not_found" });
      }
      // An admin sees it exists; only a published phenomenon is ever computed.
      const asAdmin = await http().get(`/phenomena/${id}/index`).auth(admin, { type: "bearer" }).expect(404);
      expect(asAdmin.body).toMatchObject({ code: "index_not_computed" });
    }
  });

  it("answers phenomenon_not_found for a phenomenon that does not exist", async () => {
    for (const path of ["/phenomena/999999/index", "/phenomena/999999/index/history", "/phenomena/999999/index/history/1"]) {
      expect((await http().get(path).expect(404)).body).toMatchObject({ code: "phenomenon_not_found" });
    }
  });

  describe("its history rebuild", () => {
    const rebuildOf = (id: number, token?: string) => {
      const call = http().get(`/phenomena/${id}/index/history-rebuild`);
      return token ? call.auth(token, { type: "bearer" }) : call;
    };

    it("is for analysts: it answers 401 without a token and 403 to a plain user", async () => {
      const id = await insertPhenomenon(db, count);
      await rebuildOf(id).expect(401);
      await rebuildOf(id, user).expect(403);
    });

    it("says whether the history is up to date, or a rebuild waits or runs, and from which day", async () => {
      const id = await insertPhenomenon(db, count);
      expect((await rebuildOf(id, analyst).expect(200)).body).toEqual({ state: "up_to_date" });

      await sql`INSERT INTO phenomenon_index_rebuild_request (phenomenon_id, from_date) VALUES (${id}, '2026-11-20')`.execute(db);
      expect((await rebuildOf(id, analyst).expect(200)).body).toEqual({ state: "waiting", from: "2026-11-20" });

      await sql`UPDATE phenomenon_index_rebuild_request SET started_at = now() WHERE phenomenon_id = ${id}`.execute(db);
      expect((await rebuildOf(id, analyst).expect(200)).body).toEqual({ state: "running", from: "2026-11-20" });
    });

    it("hides a draft phenomenon from analysts and answers phenomenon_not_found for one that does not exist", async () => {
      const draft = await insertPhenomenon(db, count, { status: "draft" });
      expect((await rebuildOf(draft, analyst).expect(404)).body).toMatchObject({ code: "phenomenon_not_found" });
      expect((await rebuildOf(draft, admin).expect(200)).body).toEqual({ state: "up_to_date" });
      expect((await rebuildOf(999999, analyst).expect(404)).body).toMatchObject({ code: "phenomenon_not_found" });
    });
  });

  describe("its history", () => {
    const historyOf = async (id: number, token?: string) => {
      const call = http().get(`/phenomena/${id}/index/history`);
      return (await (token ? call.auth(token, { type: "bearer" }) : call).expect(200)).body as {
        since: string;
        items: { snapshotId: number; computedAt: string }[];
      };
    };

    it("lists every computation since the phenomenon's last change, oldest first, and returns each like the index", async () => {
      const id = await insertPhenomenon(db, operation("divide", count, population), { revision: 4 });
      const author = await createAuthor(db, "index-history-author");
      await fileReports(db, author, id, [[1, { victims: 1 }]]);
      await calculator.recompute(id);
      await fileReports(db, author, id, [[2, { victims: 1 }]]);
      await calculator.recompute(id);

      const { since, items } = await historyOf(id);
      const { map_changed_at } = await db.selectFrom("phenomenon").select("map_changed_at").where("id", "=", id).executeTakeFirstOrThrow();
      expect(since).toBe(map_changed_at.toISOString());
      expect(items).toHaveLength(2);
      expect(items[0]!.computedAt < items[1]!.computedAt).toBe(true);

      const first = await http().get(`/phenomena/${id}/index/history/${items[0]!.snapshotId}`).expect(200);
      expect(first.body).toEqual({
        phenomenonId: id,
        computedAt: items[0]!.computedAt,
        phenomenonRevision: 4,
        partitionVersion: 1,
        regions: [
          { regionId: 1, value: 0.01 },
          { regionId: 2, value: 0 },
          { regionId: 3, value: null },
          { regionId: 4, value: 0 },
        ],
      });
      // The latest one is the index itself.
      const last = await http().get(`/phenomena/${id}/index/history/${items[1]!.snapshotId}`).expect(200);
      const index = await http().get(`/phenomena/${id}/index`).expect(200);
      expect(last.body).toEqual(index.body);
    });

    it("starts over when the phenomenon changes, hiding what came before", async () => {
      const id = await insertPhenomenon(db, count);
      await calculator.recompute(id);
      const [before] = (await historyOf(id)).items;

      await db
        .updateTable("phenomenon")
        .set({ name: "Renamed", revision: 3, map_revision: 3, updated_at: sql<Date>`now()`, map_changed_at: sql<Date>`now()` })
        .where("id", "=", id)
        .execute();
      expect((await historyOf(id)).items).toEqual([]);
      const hidden = await http().get(`/phenomena/${id}/index/history/${before!.snapshotId}`).expect(404);
      expect(hidden.body).toMatchObject({ code: "index_snapshot_not_found" });

      await calculator.recompute(id);
      expect((await historyOf(id)).items).toHaveLength(1);
    });

    it("does not start over, nor recompute, when only the formal complaint changes through the API", async () => {
      const id = await insertPhenomenon(db, count);
      await calculator.recompute(id);
      const before = await historyOf(id);
      const phenomenon = (await http().get(`/phenomena/${id}`).expect(200)).body as Schemas["Phenomenon"];
      const { name, description, characteristics, weightingFunction } = phenomenon;
      const formalComplaint = { message: "Not a complaint.", contacts: [{ label: "SIAPATEL", phones: ["073"], emails: [] }] };

      const changed = await http()
        .put(`/phenomena/${id}`)
        .auth(admin, { type: "bearer" })
        .send({ baseRevision: phenomenon.revision, name, description, characteristics, weightingFunction, formalComplaint })
        .expect(200);
      const saved = changed.body as Schemas["Phenomenon"];
      expect(saved).toMatchObject({ revision: phenomenon.revision + 1, formalComplaint });
      expect(saved.updatedAt > phenomenon.updatedAt).toBe(true);
      expect(await historyOf(id)).toEqual(before);
      const index = (await http().get(`/phenomena/${id}/index`).expect(200)).body as { phenomenonRevision: number };
      expect(index.phenomenonRevision).toBe(phenomenon.revision);
      expect(await calculator.findOutdated()).not.toContain(id);

      // Any other change still starts over, with a computation of its own.
      await http()
        .put(`/phenomena/${id}`)
        .auth(admin, { type: "bearer" })
        .send({ baseRevision: phenomenon.revision + 1, name: "Renamed", description, characteristics, weightingFunction })
        .expect(200);
      expect(await calculator.findOutdated()).toContain(id);
      await calculator.recompute(id);
      const after = await historyOf(id);
      expect(after.since > before.since).toBe(true);
      expect(after.items).toHaveLength(1);
      expect(after.items[0]!.snapshotId).not.toBe(before.items[0]!.snapshotId);
    });

    it("answers index_snapshot_not_found for a snapshot of another phenomenon or one that does not exist", async () => {
      const [one, other] = [await insertPhenomenon(db, count), await insertPhenomenon(db, count)];
      await calculator.recompute(other);
      const [snapshot] = (await historyOf(other)).items;
      for (const path of [`/phenomena/${one}/index/history/${snapshot!.snapshotId}`, `/phenomena/${one}/index/history/999999`]) {
        expect((await http().get(path).expect(404)).body).toMatchObject({ code: "index_snapshot_not_found" });
      }
      expect((await historyOf(one)).items).toEqual([]);
    });

    it("hides a draft or an archived phenomenon's history from everyone but admins", async () => {
      for (const status of ["draft", "archived"] as const) {
        const id = await insertPhenomenon(db, count, { status });
        for (const call of [http().get(`/phenomena/${id}/index/history`), http().get(`/phenomena/${id}/index/history`).auth(user, { type: "bearer" })]) {
          expect((await call.expect(404)).body).toMatchObject({ code: "phenomenon_not_found" });
        }
        expect((await historyOf(id, admin)).items).toEqual([]);
      }
    });

    // Last: it saves a new partition version, which every later computation would use.
    it("starts over when a new partition version is saved", async () => {
      const id = await insertPhenomenon(db, count);
      await calculator.recompute(id);
      expect((await historyOf(id)).items).toHaveLength(1);

      await db.insertInto("partition_version").values({ number: 2, author_account_id: null }).execute();
      const { since, items } = await historyOf(id);
      const { created_at } = await db.selectFrom("partition_version").select("created_at").where("number", "=", 2).executeTakeFirstOrThrow();
      expect(since).toBe(created_at.toISOString());
      expect(items).toEqual([]);
    });
  });
});
