import type { NestExpressApplication } from "@nestjs/platform-express";
import { decodeJwt } from "jose";
import { type Kysely, sql } from "kysely";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Schemas } from "../src/libs/api/contract.js";
import { createDatabase, type Database } from "../src/libs/db/database.js";
import { mailQueue } from "../src/libs/mail/mailbox.js";
import { signInAs } from "./support/accounts.js";
import { startTestApp } from "./support/app.js";
import { createIsolatedDatabase } from "./support/database.js";
import { issueAccessToken, issueAdminToken, testKeycloakAdminOptions, type TestUsername, testUserProfile } from "./support/keycloak.js";
import { mailTo, waitForMailTo } from "./support/mailpit.js";

// The application works its jobs here, so mail really goes out to the test Mailpit. It runs on
// a database of its own, so its workers never take jobs other specs queue to look at.
//
// Each person is used by this spec only: rita is the admin, sam has his name and email changed,
// tina only her name, uma edits her own details, and vera is edited while the mail server is
// down and is sent Keycloak's own mail.
//
// A mail goes out when a pg-boss worker picks its job up, which under a busy suite can take
// longer than the default 5 seconds, so the tests get as long as `waitForMailTo` waits and more.
describe("mail", { timeout: 30_000 }, () => {
  let app: NestExpressApplication;
  let databaseUrl: string;
  let db: Kysely<Database>;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    databaseUrl = await createIsolatedDatabase("mail_spec");
    db = createDatabase(databaseUrl);
    app = await startTestApp({ DATABASE_URL: databaseUrl, JOB_WORKERS: "true" });
  });

  afterAll(async () => {
    await app.close();
    await db.destroy();
  });

  const accountIdOf = async (token: string) =>
    ((await http().get("/accounts/me").auth(token, { type: "bearer" }).expect(200)).body as Schemas["Account"]).id;
  const editOf = (token: string, accountId: string, body: Schemas["AccountProfile"]) =>
    http().put(`/accounts/${accountId}/profile`).auth(token, { type: "bearer" }).send(body).expect(200);
  /** The mail jobs queued for an address, whatever their state. */
  const mailJobsTo = async (address: string) =>
    (await sql<{ state: string }>`SELECT state FROM pgboss.job WHERE name = ${mailQueue} AND data->>'to' = ${address}`.execute(db)).rows;
  const emailOf = (username: TestUsername) => testUserProfile(username).email;

  describe("when an admin changes someone's details", () => {
    it("tells them at their new and their previous address", async () => {
      const admin = await signInAs("rita", "admin", databaseUrl);
      const sam = await accountIdOf(await signInAs("sam", "user", databaseUrl));
      const newEmail = "sam.moved@tests.phenomena-atlas.local";

      await editOf(admin, sam, { firstName: "Samuel", lastName: "Tester", email: newEmail });

      const [atNew] = await waitForMailTo(newEmail);
      const [atPrevious] = await waitForMailTo(emailOf("sam"));
      for (const mail of [atNew, atPrevious]) {
        expect(mail).toMatchObject({
          from: "no-reply@tests.phenomena-atlas.local",
          subject: "An administrator changed your account details",
        });
        expect(mail?.text).toContain("- First name: Sam -> Samuel");
        expect(mail?.text).toContain(`- Email: ${emailOf("sam")} -> ${newEmail}`);
        expect(mail?.text).not.toContain("Last name");
        expect(mail?.html).toContain("<li>First name: Sam &rarr; Samuel</li>");
      }
      expect(atNew?.to).toEqual([newEmail]);
      expect(atPrevious?.to).toEqual([emailOf("sam")]);
    });

    it("tells them once when their address stays the same", async () => {
      const admin = await signInAs("rita", "admin", databaseUrl);
      const tina = await accountIdOf(await signInAs("tina", "user", databaseUrl));

      await editOf(admin, tina, { firstName: "Tina", lastName: "Renamed", email: emailOf("tina") });

      const mails = await waitForMailTo(emailOf("tina"));
      expect(mails).toHaveLength(1);
      expect(mails[0]?.text).toContain("- Last name: Tester -> Renamed");
      expect(await mailJobsTo(emailOf("tina"))).toEqual([{ state: "completed" }]);
    });
  });

  it("tells nobody when people change their own details, as admins or not", async () => {
    const uma = await signInAs("uma", "admin", databaseUrl);
    const umaId = await accountIdOf(uma);

    await editOf(uma, umaId, { firstName: "Uma", lastName: "Admin", email: emailOf("uma") });
    await http()
      .put("/accounts/me/profile")
      .auth(uma, { type: "bearer" })
      .send({ firstName: "Uma", lastName: "Again", email: emailOf("uma") })
      .expect(200);

    expect(await mailJobsTo(emailOf("uma"))).toEqual([]);
  });

  it("is retried while the mail server cannot be reached", async () => {
    const unreachableUrl = await createIsolatedDatabase("mail_spec_unreachable");
    const unreachable = await startTestApp({ DATABASE_URL: unreachableUrl, JOB_WORKERS: "true", SMTP_PORT: "1" });
    const jobs = createDatabase(unreachableUrl);
    try {
      const admin = await signInAs("rita", "admin", unreachableUrl);
      const vera = await signInAs("vera", "user", unreachableUrl);
      const veraId = ((await request(unreachable.getHttpServer()).get("/accounts/me").auth(vera, { type: "bearer" }).expect(200)).body as Schemas["Account"]).id;
      await request(unreachable.getHttpServer())
        .put(`/accounts/${veraId}/profile`)
        .auth(admin, { type: "bearer" })
        .send({ firstName: "Vera", lastName: "Unreachable", email: emailOf("vera") })
        .expect(200);

      const deadline = Date.now() + 20_000;
      let job: { state: string; retry_count: number; retry_limit: number } | undefined;
      while (job?.state !== "retry" && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        job = (
          await sql<{ state: string; retry_count: number; retry_limit: number }>`
            SELECT state, retry_count, retry_limit FROM pgboss.job WHERE name = ${mailQueue}
          `.execute(jobs)
        ).rows[0];
      }
      // Failed once and waiting to be tried again. pg-boss counts a retry when it starts it.
      expect(job).toEqual({ state: "retry", retry_count: 0, retry_limit: 5 });
    } finally {
      await unreachable.close();
      await jobs.destroy();
    }
  });

  it("is how Keycloak sends its own, such as a password reset", async () => {
    const { adminUrl } = testKeycloakAdminOptions();
    const vera = decodeJwt(await issueAccessToken({ username: "vera" })).sub as string;

    const sent = await fetch(`${adminUrl}/users/${vera}/execute-actions-email`, {
      method: "PUT",
      headers: { authorization: `Bearer ${await issueAdminToken()}`, "content-type": "application/json" },
      body: JSON.stringify(["UPDATE_PASSWORD"]),
    });

    expect(sent.status).toBe(204);
    const [mail] = await waitForMailTo(emailOf("vera"));
    expect(mail).toMatchObject({ from: "no-reply@phenomena-atlas.local", to: [emailOf("vera")] });
    expect(mail?.text).toContain("/realms/phenomena-atlas/login-actions/action-token?key=");
    expect(await mailTo(emailOf("vera"))).toHaveLength(1);
  });
});
