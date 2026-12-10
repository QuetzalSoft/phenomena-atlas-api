import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contractSpecPath, type Schemas } from "../../src/libs/api/contract.js";
import { createDatabase } from "../../src/libs/db/database.js";
import { signInAs } from "../support/accounts.js";
import { startTestApp } from "../support/app.js";
import { createCategory } from "../support/categories.js";
import { createIsolatedDatabase } from "../support/database.js";
import { seedPartition } from "../support/phenomenon-index.js";
import { giveColorStops } from "../support/phenomena.js";

// Property-based tests of the API against its contract, with Schemathesis: it generates
// requests from the pinned OpenAPI document, valid and invalid, and checks every answer.
// The API runs as in the other specs, against PostGIS, Keycloak and Mailpit, with response
// validation on, and with data in place so that generated ids sometimes find something.
// It needs uv (https://docs.astral.sh/uv/) on the PATH. Run it with `bun run test:contract-fuzz`.

/** At least two weeks old when chosen; bump it on purpose, not by accident. */
const schemathesis = "schemathesis@4.34.2";

/**
 * What every answer is checked for. Left out: positive_data_acceptance, since a valid request
 * may still be refused by a business rule (a phenomenon that does not exist, a stale revision);
 * and the checks that need OpenAPI links, which the contract does not declare.
 */
const checks = [
  "not_a_server_error",
  "status_code_conformance",
  "content_type_conformance",
  "response_headers_conformance",
  "response_schema_conformance",
  "negative_data_rejection",
  "missing_required_header",
  "unsupported_method",
  "allow_header_conformance",
  "ignored_auth",
];

/** Runs Schemathesis and resolves with its exit code, its output going to this test's output. */
function runSchemathesis(args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn("uvx", [schemathesis, "run", ...args], { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

describe("the API against its contract", () => {
  let app: NestExpressApplication;
  let baseUrl: string;
  let admin: string;
  let user: string;

  beforeAll(async () => {
    const databaseUrl = await createIsolatedDatabase("contract_fuzz");
    const db = createDatabase(databaseUrl);
    try {
      await seedPartition(db);
    } finally {
      await db.destroy();
    }
    app = await startTestApp({ DATABASE_URL: databaseUrl });
    await app.listen(0, "127.0.0.1");
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    [admin, user] = [await signInAs("alice", "admin", databaseUrl), await signInAs("bob", "user", databaseUrl)];

    // A published phenomenon with a report, so that ids 1 point at something.
    const http = () => request(app.getHttpServer());
    const category = await createCategory(app, admin, "Contract fuzzing");
    const created = (
      await http()
        .post("/phenomena")
        .auth(admin, { type: "bearer" })
        .send({
          name: "Fuzzed phenomenon",
          description: "",
          categoryId: category.id,
          characteristics: [{ type: "number", key: "victims", label: "Victims", required: true, retired: false, integer: true }],
          weightingFunction: { kind: "aggregate", function: "count" },
        } satisfies Schemas["PhenomenonDefinition"])
        .expect(201)
    ).body as Schemas["Phenomenon"];
    const stops = await giveColorStops(app, admin, created);
    await http().put(`/phenomena/${created.id}/status`).auth(admin, { type: "bearer" }).send({ baseRevision: stops.revision, status: "published" }).expect(200);
    await http()
      .post(`/phenomena/${created.id}/incident-reports`)
      .auth(user, { type: "bearer" })
      .send({ regionId: 1, occurredOn: "2026-11-01", values: { victims: 1 } })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  const common = () => [
    contractSpecPath,
    "--url",
    baseUrl,
    "--checks",
    checks.join(","),
    "--max-examples",
    process.env.CONTRACT_FUZZ_EXAMPLES ?? "50",
    "--seed",
    process.env.CONTRACT_FUZZ_SEED ?? "829",
    "--workers",
    "4",
    "--no-color",
    "--report",
    "junit",
    "--report-dir",
    "schemathesis-report",
  ];

  it("answers every generated request as an admin as the contract says", async () => {
    expect(await runSchemathesis([...common(), "--header", `Authorization: Bearer ${admin}`, "--report-junit-path", "schemathesis-report/admin.xml"])).toBe(0);
  });

  it("answers every generated request without a token as the contract says", async () => {
    expect(await runSchemathesis([...common(), "--report-junit-path", "schemathesis-report/anonymous.xml"])).toBe(0);
  });
});
