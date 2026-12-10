import type { NestExpressApplication } from "@nestjs/platform-express";
import { sql } from "kysely";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Schemas } from "../src/libs/api/contract.js";
import { createDatabase } from "../src/libs/db/database.js";
import { signInAs } from "./support/accounts.js";
import { startTestApp } from "./support/app.js";
import { createCategory } from "./support/categories.js";
import { createIsolatedDatabase } from "./support/database.js";
import { giveColorStops } from "./support/phenomena.js";

// Bulk loads need a region partition, so this spec runs against a database of its own, as
// incident-reports.e2e-spec.ts does. alice is the admin, bob an analyst, erin a plain user.

type Phenomenon = Schemas["Phenomenon"];

const victims: Schemas["Characteristic"] = { type: "number", key: "victims", label: "Victims", required: true, retired: false, integer: true, minimum: 1 };
const severity: Schemas["Characteristic"] = {
  type: "choice",
  key: "severity",
  label: "Severity",
  required: true,
  retired: false,
  options: [
    { key: "low", label: "Low", weight: 1, retired: false },
    { key: "high", label: "High", weight: 3, retired: false },
  ],
};
const weapon: Schemas["Characteristic"] = { type: "boolean", key: "weapon", label: "Weapon involved", required: false, retired: false };
const witness: Schemas["Characteristic"] = { type: "text", key: "witness", label: "Old question", required: false, retired: true, maxLength: 100 };

let categoryId: number;

const definition = (name: string): Schemas["PhenomenonDefinition"] => ({
  name,
  categoryId,
  description: `${name}, for the bulk load tests.`,
  characteristics: [victims, severity, weapon, witness],
  weightingFunction: { kind: "aggregate", function: "count" },
});

const square = (west: number, south: number) =>
  `MULTIPOLYGON(((${west} ${south}, ${west + 0.01} ${south}, ${west + 0.01} ${south + 0.01}, ${west} ${south + 0.01}, ${west} ${south})))`;

/** Regions 1 (Centro), 3 (Sur) and 4 (Oeste) are current; 2 (Norte) was retired in version 2. */
async function seedPartition(databaseUrl: string): Promise<void> {
  const db = createDatabase(databaseUrl);
  try {
    await sql`INSERT INTO municipality (code, name, geometry) VALUES ('14039', 'Guadalajara', ST_GeomFromText(${square(-103.4, 20.6)}, 4326))`.execute(db);
    await sql`INSERT INTO partition_version (number) VALUES (1), (2)`.execute(db);
    await sql`INSERT INTO region (municipality_code, created_in, retired_in) VALUES ('14039', 1, NULL), ('14039', 1, 2), ('14039', 1, NULL), ('14039', 1, NULL)`.execute(db);
    await sql`
      INSERT INTO region_state (region_id, valid_from, valid_to, name, population, geometry) VALUES
        (1, 1, NULL, 'Centro', 100, ST_GeomFromText(${square(-103.4, 20.6)}, 4326)),
        (2, 1, 2, 'Norte', 50, ST_GeomFromText(${square(-103.4, 20.6)}, 4326)),
        (3, 1, NULL, 'Sur', 70, ST_GeomFromText(${square(-103.4, 20.6)}, 4326)),
        (4, 1, NULL, 'Oeste, "viejo"', 20, ST_GeomFromText(${square(-103.4, 20.6)}, 4326))
    `.execute(db);
  } finally {
    await db.destroy();
  }
}

const header = "regionId,occurredOn,description,victims,severity,weapon";

describe("bulk load of incident reports", () => {
  let app: NestExpressApplication;
  let databaseUrl: string;
  let admin: string;
  let analyst: string;
  let user: string;
  let published: Phenomenon;
  let draftPhenomenon: Phenomenon;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    databaseUrl = await createIsolatedDatabase("incident_report_loads");
    await seedPartition(databaseUrl);
    app = await startTestApp({ DATABASE_URL: databaseUrl });
    [admin, analyst, user] = [await signInAs("alice", "admin", databaseUrl), await signInAs("bob", "analyst", databaseUrl), await signInAs("erin", "user", databaseUrl)];
    categoryId = (await createCategory(app, admin, "Bulk load tests")).id;
    published = await create("Bulk load phenomenon", true);
    draftPhenomenon = await create("Bulk load draft", false);
  });

  afterAll(async () => {
    await app.close();
  });

  async function create(name: string, publish: boolean): Promise<Phenomenon> {
    let phenomenon = await giveColorStops(
      app,
      admin,
      (await http().post("/phenomena").auth(admin, { type: "bearer" }).send(definition(name)).expect(201)).body as Phenomenon,
    );
    if (publish) {
      phenomenon = (
        await http()
          .put(`/phenomena/${phenomenon.id}/status`)
          .auth(admin, { type: "bearer" })
          .send({ baseRevision: phenomenon.revision, status: "published" })
          .expect(200)
      ).body as Phenomenon;
    }
    return phenomenon;
  }

  const load = (csv: string, token = analyst, phenomenonId = published.id) =>
    http().post(`/phenomena/${phenomenonId}/incident-report-loads`).auth(token, { type: "bearer" }).set("Content-Type", "text/csv").send(csv);

  const reportCount = async (phenomenonId: number): Promise<number> => {
    const db = createDatabase(databaseUrl);
    try {
      const row = await db.selectFrom("incident_report").select((eb) => eb.fn.countAll<string>().as("count")).where("phenomenon_id", "=", phenomenonId).executeTakeFirstOrThrow();
      return Number(row.count);
    } finally {
      await db.destroy();
    }
  };

  it("loads a file whole and records who loaded it", async () => {
    const csv = [header, '1,2026-11-01,"Near the market, at night",2,high,true', "3,2026-11-02,,1,low,"].join("\r\n");

    const response = await load(csv).expect(201);

    expect(response.body).toMatchObject({ phenomenonId: published.id, reportCount: 2 });
    expect(await reportCount(published.id)).toBe(2);
    const mine = await http().get("/accounts/me/incident-reports").auth(analyst, { type: "bearer" }).expect(200);
    expect((mine.body as Schemas["IncidentReportPage"]).items).toHaveLength(2);
  });

  it("refuses the same file twice", async () => {
    const csv = [header, "1,2026-10-01,,1,low,"].join("\n");
    await load(csv).expect(201);

    const again = await load(csv).expect(409);

    expect(again.body).toMatchObject({ code: "incident_report_load_duplicate" });
  });

  it("loads nothing when a row is wrong, and lists every problem", async () => {
    const before = await reportCount(published.id);
    const csv = [header, "1,2026-10-02,,1,low,", "999,2026-10-02,,1,low,", "1,2999-01-01,,1,low,", "1,2026-10-02,,0,low,", "x,2026-10-02,,1,low,"].join("\n");

    const response = await load(csv).expect(400);

    const body = response.body as Schemas["Error"];
    expect(body.code).toBe("invalid_incident_report_load");
    expect(body.details).toMatchObject({
      truncated: false,
      problems: [
        { row: 3, column: "regionId", code: "region_not_found" },
        { row: 4, column: "occurredOn", code: "occurred_in_future" },
        { row: 5, column: "victims", code: "number_out_of_range" },
        { row: 6, column: "regionId", code: "invalid_region_id" },
      ],
    });
    expect(await reportCount(published.id)).toBe(before);
  });

  it("treats a retired region as unknown", async () => {
    const response = await load([header, "2,2026-10-03,,1,low,"].join("\n")).expect(400);

    expect((response.body as Schemas["Error"]).details).toMatchObject({ problems: [{ row: 2, column: "regionId", code: "region_not_found" }] });
  });

  it("refuses a file that is not a table of the right shape", async () => {
    const missingColumn = await load("regionId,occurredOn,victims\n1,2026-10-04,1").expect(400);
    expect(missingColumn.body).toMatchObject({ code: "invalid_csv_file" });

    const noRows = await load(header).expect(400);
    expect(noRows.body).toMatchObject({ code: "invalid_csv_file" });
  });

  it("refuses a file over the size limit with its own code", async () => {
    const big = `${header}\n${"1,2026-10-05,".padEnd(6 * 1024 * 1024, "x")},1,low,`;

    const response = await load(big).expect(400);

    expect(response.body).toMatchObject({ code: "file_too_large" });
  });

  it("does not accept a phenomenon that is not published, or an unknown one", async () => {
    const csv = [header, "1,2026-10-06,,1,low,"].join("\n");

    expect((await load(csv, analyst, draftPhenomenon.id).expect(409)).body).toMatchObject({ code: "phenomenon_not_accepting_reports" });
    expect((await load(csv, analyst, 999_999).expect(404)).body).toMatchObject({ code: "phenomenon_not_found" });
  });

  it("is for analysts and admins only", async () => {
    const csv = [header, "1,2026-10-07,,1,low,"].join("\n");

    await load(csv, user).expect(403);
    await http().post(`/phenomena/${published.id}/incident-report-loads`).set("Content-Type", "text/csv").send(csv).expect(401);
    await load(csv, admin).expect(201);
  });

  it("gives the template of a phenomenon: only its active characteristics", async () => {
    const response = await http().get(`/phenomena/${published.id}/incident-report-loads/template`).auth(analyst, { type: "bearer" }).expect(200);

    expect(response.headers["content-type"]).toMatch(/^text\/csv/);
    expect(response.text).toBe("regionId,occurredOn,description,victims,severity,weapon\r\n");
    await http().get(`/phenomena/${published.id}/incident-report-loads/template`).auth(user, { type: "bearer" }).expect(403);
    const missing = await http().get("/phenomena/999999/incident-report-loads/template").auth(analyst, { type: "bearer" }).expect(404);
    // The refusal is the contract's JSON Error, not CSV.
    expect(missing.headers["content-type"]).toMatch(/^application\/json/);
    expect(missing.body).toMatchObject({ code: "phenomenon_not_found" });
  });

  it("lists the regions of the current partition, without sign-in", async () => {
    const response = await http().get("/region-partition/reference").expect(200);

    expect(response.headers["content-type"]).toMatch(/^text\/csv/);
    expect(response.text).toBe('regionId,name,municipalityCode\r\n1,Centro,14039\r\n3,Sur,14039\r\n4,"Oeste, ""viejo""",14039\r\n');
  });
});
