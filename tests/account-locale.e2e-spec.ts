import { randomUUID } from "node:crypto";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { decodeJwt } from "jose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inject } from "vitest";
import type { Schemas } from "../src/libs/api/contract.js";
import { createDatabase } from "../src/libs/db/database.js";
import { TransactionManager } from "../src/libs/db/transaction-manager.js";
import { AccountRepository } from "../src/modules/account/database/account.repository.js";
import { signInAs } from "./support/accounts.js";
import { startTestApp } from "./support/app.js";
import { issueAccessToken, keycloakAttributes } from "./support/keycloak.js";

// Each person here is used by this spec only: wendy changes her own language, xavier keeps his
// after signing in again, tess meets a broken identity provider, and yara is refused.
describe("choosing the language of an account", () => {
  let app: NestExpressApplication;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await startTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  const myAccount = async (token: string) =>
    (await http().get("/accounts/me").auth(token, { type: "bearer" }).expect(200)).body as Schemas["Account"];
  const choose = (token: string, body: unknown) =>
    http().put("/accounts/me/locale").auth(token, { type: "bearer" }).send(body as object);
  const subjectOf = (token: string) => decodeJwt(token).sub as string;

  it("needs an access token", async () => {
    const response = await http().put("/accounts/me/locale").send({ locale: "en" }).expect(401);

    expect(response.body).toMatchObject({ code: "unauthorized" });
  });

  it("starts a new account in Spanish when its token does not say", async () => {
    const token = await signInAs("wendy", "user");

    expect((await myAccount(token)).locale).toBe("es");
  });

  it("changes the language in the answer, the account and Keycloak", async () => {
    const token = await signInAs("wendy", "user");

    const response = await choose(token, { locale: "en" }).expect(200);

    expect(response.body).toMatchObject({ username: "wendy", locale: "en" });
    expect((await myAccount(token)).locale).toBe("en");
    expect((await keycloakAttributes(subjectOf(token))).locale).toEqual(["en"]);
  });

  it("keeps the language when the person signs in again with a new token", async () => {
    const token = await signInAs("xavier", "user");
    await choose(token, { locale: "en" }).expect(200);

    const later = await issueAccessToken({ username: "xavier" });

    expect((await myAccount(later)).locale).toBe("en");
  });

  it("keeps the other attributes Keycloak holds for the person", async () => {
    const token = await signInAs("xavier", "user");
    const before = await keycloakAttributes(subjectOf(token));

    await choose(token, { locale: "es" }).expect(200);

    expect(await keycloakAttributes(subjectOf(token))).toEqual({ ...before, locale: ["es"] });
  });

  it("refuses a language the product is not available in, and a missing one", async () => {
    const token = await signInAs("yara", "user");
    const before = await myAccount(token);

    for (const body of [{ locale: "fr" }, { locale: "" }, {}, { locale: 3 }]) {
      const response = await choose(token, body).expect(400);
      expect(response.body).toMatchObject({ code: "invalid_request" });
    }
    expect(await myAccount(token)).toEqual(before);
  });

  it("changes nothing when Keycloak cannot be reached", async () => {
    const token = await signInAs("tess", "user");
    const before = await myAccount(token);
    const brokenApp = await startTestApp({ KEYCLOAK_ADMIN_CLIENT_SECRET: "not-the-secret" });
    try {
      const response = await request(brokenApp.getHttpServer())
        .put("/accounts/me/locale")
        .auth(token, { type: "bearer" })
        .send({ locale: "en" })
        .expect(503);

      expect(response.body).toMatchObject({ code: "account_update_unavailable" });
    } finally {
      await brokenApp.close();
    }

    expect(await myAccount(token)).toEqual(before);
  });

  it("has no operation to change another account's language", async () => {
    const token = await signInAs("yara", "admin");
    const other = await myAccount(await signInAs("tess", "user"));

    await http().put(`/accounts/${other.id}/locale`).auth(token, { type: "bearer" }).send({ locale: "en" }).expect(404);
  });

  describe("a new account", () => {
    const withRepository = async <T>(work: (accounts: AccountRepository) => Promise<T>): Promise<T> => {
      const db = createDatabase(inject("databaseUrl"));
      try {
        return await work(new AccountRepository(new TransactionManager(db)));
      } finally {
        await db.destroy();
      }
    };

    it("starts in the language its first token says, and a later token does not undo a choice", async () => {
      const subject = randomUUID();

      const created = await withRepository((accounts) => accounts.ensureForPrincipal({ subject, locale: "en" }));
      expect(created.toProps().locale).toBe("en");

      await withRepository(async (accounts) => {
        const account = await accounts.ensureForPrincipal({ subject, locale: "en" });
        account.changeLocale("es");
        await accounts.saveLocale(account);
      });
      const later = await withRepository((accounts) => accounts.ensureForPrincipal({ subject, username: "x", locale: "en" }));

      expect(later.toProps().locale).toBe("es");
    });

    it("starts in Spanish when its first token has no language", async () => {
      const created = await withRepository((accounts) => accounts.ensureForPrincipal({ subject: randomUUID() }));

      expect(created.toProps().locale).toBe("es");
    });
  });
});
