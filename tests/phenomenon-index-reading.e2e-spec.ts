import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Kysely } from "kysely";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  let user: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const databaseUrl = await createIsolatedDatabase("phenomenon_index_reading");
    db = createDatabase(databaseUrl);
    calculator = new PhenomenonIndexCalculator(new TransactionManager(db));
    await seedPartition(db);
    app = await startTestApp({ DATABASE_URL: databaseUrl });
    [admin, user] = [await signInAs("grace", "admin", databaseUrl), await signInAs("judy", "user", databaseUrl)];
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
    const response = await http().get("/phenomena/999999/index").expect(404);
    expect(response.body).toMatchObject({ code: "phenomenon_not_found" });
  });
});
