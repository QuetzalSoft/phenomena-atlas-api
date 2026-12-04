import type { NestExpressApplication } from "@nestjs/platform-express";
import { decodeJwt } from "jose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Schemas } from "../src/libs/api/contract.js";
import { signInAs } from "./support/accounts.js";
import { startTestApp } from "./support/app.js";
import { issueAccessToken, issueAdminToken, testKeycloakAdminOptions, type TestUsername, testUserProfile } from "./support/keycloak.js";

// Each person here is used by this spec only: lena edits her own details, mike is edited by
// an admin, nina is refused, oscar keeps using a token issued before his edit, quinn is an
// analyst whose edit hits a broken identity provider, pete sends his email back and has his
// names trimmed, and olga is the admin, who also edits her own details.
describe("editing account details", () => {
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
  const editOwn = (token: string, body: unknown) => http().put("/accounts/me/profile").auth(token, { type: "bearer" }).send(body as object);
  const editOf = (token: string, accountId: string, body: unknown) =>
    http().put(`/accounts/${accountId}/profile`).auth(token, { type: "bearer" }).send(body as object);
  const newDetails = (username: TestUsername): Schemas["AccountProfile"] => ({
    firstName: `${testUserProfile(username).firstName}-edited`,
    lastName: "Renamed",
    email: `${username}.edited@tests.phenomena-atlas.local`,
  });
  const newNames = (username: TestUsername): Schemas["MyProfile"] => ({
    firstName: `${testUserProfile(username).firstName}-edited`,
    lastName: "Renamed",
  });
  const expectedAccount = (details: Schemas["AccountProfile"]) => ({
    firstName: details.firstName,
    lastName: details.lastName,
    name: `${details.firstName} ${details.lastName}`,
    email: details.email,
  });
  /** What Keycloak now holds for the person, as a token issued after the edit shows it. */
  const keycloakClaims = async (username: TestUsername) => {
    const claims = decodeJwt(await issueAccessToken({ username }));
    return { firstName: claims.given_name, lastName: claims.family_name, name: claims.name, email: claims.email };
  };

  describe("one's own details", () => {
    it("needs an access token", async () => {
      const response = await http().put("/accounts/me/profile").send(newNames("lena")).expect(401);

      expect(response.body).toMatchObject({ code: "unauthorized" });
    });

    it("changes the first and last name in the answer, the account and Keycloak, and keeps the email", async () => {
      const token = await signInAs("lena", "user");
      await myAccount(token);
      const names = newNames("lena");
      const kept = expectedAccount({ ...names, email: testUserProfile("lena").email });

      const response = await editOwn(token, names).expect(200);

      expect(response.body).toMatchObject({ username: "lena", role: "user", ...kept });
      expect(await myAccount(token)).toMatchObject(kept);
      expect(await keycloakClaims("lena")).toEqual(kept);
      // Signing in again, with the details Keycloak now holds, shows the same account.
      expect(await myAccount(await issueAccessToken({ username: "lena" }))).toEqual(response.body);
    });

    it("accepts the current email sent back, in any case, and keeps it verified", async () => {
      const token = await signInAs("pete", "user");
      const details = { ...newNames("pete"), email: testUserProfile("pete").email.toUpperCase() };

      await editOwn(token, details).expect(200);

      const claims = decodeJwt(await issueAccessToken({ username: "pete" }));
      expect(claims).toMatchObject({ given_name: details.firstName, email: testUserProfile("pete").email, email_verified: true });
    });

    it("refuses a different email, which Keycloak changes once it is confirmed, and changes nothing", async () => {
      const token = await signInAs("nina", "user");
      const before = await myAccount(token);
      const claimsBefore = await keycloakClaims("nina");

      for (const email of ["nina.edited@tests.phenomena-atlas.local", testUserProfile("alice").email]) {
        const response = await editOwn(token, { ...newNames("nina"), email }).expect(400);
        expect(response.body).toMatchObject({ code: "email_change_needs_confirmation" });
      }
      expect(await myAccount(token)).toEqual(before);
      expect(await keycloakClaims("nina")).toEqual(claimsBefore);
    });

    it("refuses values outside the limits of the request body, before anything is written", async () => {
      const token = await signInAs("nina", "user");
      const before = await myAccount(token);

      for (const body of [
        { ...newNames("nina"), firstName: "" },
        { ...newNames("nina"), lastName: "x".repeat(101) },
        { ...newNames("nina"), email: "not-an-email" },
        { firstName: "Nina" },
      ]) {
        const response = await editOwn(token, body).expect(400);
        expect(response.body).toMatchObject({ code: "invalid_request" });
      }
      expect(await myAccount(token)).toEqual(before);
    });

    it("trims the names, and refuses one that is only spaces", async () => {
      const token = await signInAs("pete", "user");

      const trimmed = await editOwn(token, { firstName: "  Peter ", lastName: " Trimmed  " }).expect(200);
      expect(trimmed.body).toMatchObject({ firstName: "Peter", lastName: "Trimmed", name: "Peter Trimmed" });
      expect(await keycloakClaims("pete")).toMatchObject({ firstName: "Peter", lastName: "Trimmed" });

      const blank = await editOwn(token, { firstName: "Peter", lastName: "   " }).expect(400);
      expect(blank.body).toMatchObject({
        code: "invalid_request",
        details: { errors: [{ path: "/body/lastName", message: "must not be blank" }] },
      });
      expect(await myAccount(token)).toMatchObject({ lastName: "Trimmed" });
    });

    it("refuses a value Keycloak does not accept, and changes nothing", async () => {
      const token = await signInAs("nina", "user");
      const before = await myAccount(token);
      const claimsBefore = await keycloakClaims("nina");

      const response = await editOwn(token, { ...newNames("nina"), firstName: "Nina<b>" }).expect(400);

      expect(response.body).toMatchObject({ code: "invalid_account_details" });
      expect(await myAccount(token)).toEqual(before);
      expect(await keycloakClaims("nina")).toEqual(claimsBefore);
    });

    it("says so when Keycloak cannot be used, and changes nothing", async () => {
      const token = await signInAs("quinn", "analyst");
      const before = await myAccount(token);
      const brokenApp = await startTestApp({ KEYCLOAK_ADMIN_CLIENT_SECRET: "not-the-secret" });
      try {
        const response = await request(brokenApp.getHttpServer())
          .put("/accounts/me/profile")
          .auth(token, { type: "bearer" })
          .send(newNames("quinn"))
          .expect(503);

        expect(response.body).toMatchObject({ code: "account_update_unavailable" });
      } finally {
        await brokenApp.close();
      }
      expect(await myAccount(token)).toEqual(before);
      expect(await keycloakClaims("quinn")).toMatchObject({ firstName: testUserProfile("quinn").firstName });
    });

    it("is changed in Keycloak, whose update email action confirms the new address first", async () => {
      // Listing required actions in the realm file replaces Keycloak's defaults, so the ones
      // signing up and resetting a password need must stay on too.
      const response = await fetch(`${testKeycloakAdminOptions().adminUrl}/authentication/required-actions`, {
        headers: { authorization: `Bearer ${await issueAdminToken()}` },
      });
      const enabled = ((await response.json()) as { alias: string; enabled: boolean }[]).filter((action) => action.enabled).map((action) => action.alias);

      expect(enabled).toEqual(expect.arrayContaining(["UPDATE_EMAIL", "VERIFY_EMAIL", "UPDATE_PASSWORD", "UPDATE_PROFILE"]));
    });

    it("is not undone by a token issued before the edit", async () => {
      const oldToken = await signInAs("oscar", "user");
      await myAccount(oldToken);
      const names = newNames("oscar");

      await editOwn(oldToken, names).expect(200);

      // The old token still carries the old details. The account must not go back to them.
      expect(await myAccount(oldToken)).toMatchObject({ firstName: names.firstName, lastName: names.lastName });
      expect(await myAccount(await issueAccessToken({ username: "oscar" }))).toMatchObject({
        firstName: names.firstName,
        lastName: names.lastName,
      });
    });
  });

  describe("another account's details", () => {
    it("is changed by an admin, with the new email verified, so the person signs in with it at once", async () => {
      const admin = await signInAs("olga", "admin");
      const oldToken = await signInAs("mike", "user");
      const mike = await myAccount(oldToken);
      const details = newDetails("mike");

      const response = await editOf(admin, mike.id, details).expect(200);

      expect(response.body).toMatchObject({ id: mike.id, username: "mike", role: "user", ...expectedAccount(details) });
      const claims = decodeJwt(await issueAccessToken({ username: "mike" }));
      expect(claims).toMatchObject({ email: details.email, email_verified: true });
      expect(await keycloakClaims("mike")).toEqual(expectedAccount(details));
      // Mike's token predates the edit, so it does not undo it either.
      expect(await myAccount(oldToken)).toMatchObject(expectedAccount(details));
      expect(await myAccount(await issueAccessToken({ username: "mike" }))).toMatchObject(expectedAccount(details));
    });

    it("keeps the details as Keycloak saved them, such as an email in lower case", async () => {
      const admin = await signInAs("olga", "admin");
      const mike = await myAccount(await issueAccessToken({ username: "mike" }));
      const details = { ...newDetails("mike"), email: "Mike.Mixed@Tests.Phenomena-Atlas.local" };

      const response = await editOf(admin, mike.id, details).expect(200);

      const saved = expectedAccount({ ...details, email: "mike.mixed@tests.phenomena-atlas.local" });
      expect(response.body).toMatchObject(saved);
      expect(await keycloakClaims("mike")).toEqual(saved);
    });

    it("refuses an email another account has, and changes nothing", async () => {
      const admin = await signInAs("olga", "admin");
      const mike = await myAccount(await issueAccessToken({ username: "mike" }));
      const claimsBefore = await keycloakClaims("mike");

      const response = await editOf(admin, mike.id, { ...newDetails("mike"), email: testUserProfile("alice").email }).expect(409);

      expect(response.body).toMatchObject({ code: "email_already_in_use" });
      expect(await keycloakClaims("mike")).toEqual(claimsBefore);
    });

    it("does not change the admin's own email, which goes through Keycloak like anyone's", async () => {
      const admin = await signInAs("olga", "admin");
      const olga = await myAccount(admin);
      const { email } = testUserProfile("olga");

      const refused = await editOf(admin, olga.id, { ...newDetails("olga"), email: "olga.edited@tests.phenomena-atlas.local" }).expect(400);
      expect(refused.body).toMatchObject({ code: "email_change_needs_confirmation" });
      expect(await keycloakClaims("olga")).toMatchObject({ email });

      const renamed = await editOf(admin, olga.id, { ...newDetails("olga"), email }).expect(200);
      expect(renamed.body).toMatchObject({ firstName: newDetails("olga").firstName, email });
    });

    it("is refused to users and analysts", async () => {
      const mike = await myAccount(await issueAccessToken({ username: "mike" }));

      for (const token of [await signInAs("nina", "user"), await signInAs("quinn", "analyst")]) {
        const response = await editOf(token, mike.id, newDetails("mike")).expect(403);
        expect(response.body).toMatchObject({ code: "forbidden" });
      }
    });

    it("answers 404 for an account that does not exist", async () => {
      const admin = await signInAs("olga", "admin");

      const response = await editOf(admin, "00000000-0000-4000-8000-0000000000ff", newDetails("mike")).expect(404);

      expect(response.body).toMatchObject({ code: "account_not_found" });
    });
  });
});
