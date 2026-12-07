import { randomUUID } from "node:crypto";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { decodeJwt } from "jose";
import { type Kysely, sql } from "kysely";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Schemas } from "../src/libs/api/contract.js";
import { createDatabase, type Database } from "../src/libs/db/database.js";
import { buildUnsubscribeToken } from "../src/modules/notification/notification.public.js";
import { signInAs } from "./support/accounts.js";
import { startTestApp, testUnsubscribeTokenSecret } from "./support/app.js";
import { createCategory } from "./support/categories.js";
import { createIsolatedDatabase } from "./support/database.js";
import { issueAdminToken, testAuthOptions, testClientId, testKeycloakAdminOptions } from "./support/keycloak.js";
import { giveColorStops } from "./support/phenomena.js";

// Subscriptions need a region partition, and the shared database's partition belongs to
// regions.e2e-spec.ts, so this spec runs against a database of its own, where its accounts
// live too: alice is the admin, bob an analyst, erin and frank plain users. Keycloak is shared,
// so the person whose email is not verified is one this spec creates and deletes.

type Phenomenon = Schemas["Phenomenon"];
type Subscription = Schemas["Subscription"];

let categoryId: number;

const definition = (name: string): Schemas["PhenomenonDefinition"] => ({
  name,
  categoryId,
  description: `${name}, for the subscription tests.`,
  characteristics: [],
  weightingFunction: { kind: "aggregate", function: "count" },
});

/** A square of about a kilometre, as a MultiPolygon in WKT. */
const square = (west: number, south: number) =>
  `MULTIPOLYGON(((${west} ${south}, ${west + 0.01} ${south}, ${west + 0.01} ${south + 0.01}, ${west} ${south + 0.01}, ${west} ${south})))`;

/** Version 1 has Centro (1), Norte (2), Sur (3) and Oeste (4); version 2 retires Norte. */
async function seedPartition(db: Kysely<Database>): Promise<void> {
  await sql`INSERT INTO municipality (code, name, geometry) VALUES ('14039', 'Guadalajara', ST_GeomFromText(${square(-103.4, 20.6)}, 4326))`.execute(db);
  await sql`INSERT INTO partition_version (number) VALUES (1), (2)`.execute(db);
  await sql`INSERT INTO region (municipality_code, created_in, retired_in) VALUES ('14039', 1, NULL), ('14039', 1, 2), ('14039', 1, NULL), ('14039', 1, NULL)`.execute(db);
  await sql`
    INSERT INTO region_state (region_id, valid_from, valid_to, name, population, geometry) VALUES
      (1, 1, NULL, 'Centro', 100, ST_GeomFromText(${square(-103.4, 20.6)}, 4326)),
      (2, 1, 2, 'Norte', 50, ST_GeomFromText(${square(-103.4, 20.6)}, 4326)),
      (3, 1, NULL, 'Sur', 70, ST_GeomFromText(${square(-103.4, 20.6)}, 4326)),
      (4, 1, NULL, 'Oeste', 20, ST_GeomFromText(${square(-103.4, 20.6)}, 4326))
  `.execute(db);
}

/**
 * A person of this spec alone, signed in while their email was verified, whose email Keycloak
 * then marked unverified, as an admin's change once did (ADR 0027). Keycloak would not let them
 * sign in again with a password until they confirm it, but their session goes on, and a refresh
 * gives a token whose `email_verified` is false. Returns that token and the user's id, to delete.
 */
async function personWithUnverifiedEmail(): Promise<{ token: string; userId: string }> {
  const username = `unverified-${randomUUID()}`;
  const admin = { authorization: `Bearer ${await issueAdminToken()}`, "content-type": "application/json" };
  const users = `${testKeycloakAdminOptions().adminUrl}/users`;
  const created = await fetch(users, {
    method: "POST",
    headers: admin,
    body: JSON.stringify({
      username,
      email: `${username}@tests.phenomena-atlas.local`,
      firstName: "Unverified",
      lastName: "Tester",
      emailVerified: true,
      enabled: true,
      credentials: [{ type: "password", value: username, temporary: false }],
    }),
  });
  if (created.status !== 201) {
    throw new Error(`Keycloak refused to create the user: ${created.status} ${await created.text()}`);
  }
  const userId = (created.headers.get("location") ?? "").split("/").pop() as string;

  const tokenUrl = `${testAuthOptions().issuer}/protocol/openid-connect/token`;
  const signedIn = await fetch(tokenUrl, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "password", client_id: testClientId, username, password: username }),
  });
  const { refresh_token } = (await signedIn.json()) as { refresh_token: string };

  const unverified = await fetch(`${users}/${userId}`, { method: "PUT", headers: admin, body: JSON.stringify({ emailVerified: false }) });
  if (!unverified.ok) {
    throw new Error(`Keycloak refused to change the user: ${unverified.status}`);
  }
  const refreshed = await fetch(tokenUrl, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: testClientId, refresh_token }),
  });
  if (!refreshed.ok) {
    throw new Error(`Keycloak refused the refresh: ${refreshed.status} ${await refreshed.text()}`);
  }
  const { access_token } = (await refreshed.json()) as { access_token: string };
  return { token: access_token, userId };
}

async function deleteKeycloakUser(userId: string): Promise<void> {
  await fetch(`${testKeycloakAdminOptions().adminUrl}/users/${userId}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${await issueAdminToken()}` },
  });
}

describe("subscriptions", () => {
  let app: NestExpressApplication;
  let db: Kysely<Database>;
  let databaseUrl: string;
  let admin: string;
  let analyst: string;
  let user: string;
  let otherUser: string;
  let unverified: { token: string; userId: string };
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    databaseUrl = await createIsolatedDatabase("subscriptions");
    db = createDatabase(databaseUrl);
    await seedPartition(db);
    app = await startTestApp({ DATABASE_URL: databaseUrl });
    [admin, analyst, user, otherUser] = [
      await signInAs("alice", "admin", databaseUrl),
      await signInAs("bob", "analyst", databaseUrl),
      await signInAs("erin", "user", databaseUrl),
      await signInAs("frank", "user", databaseUrl),
    ];
    unverified = await personWithUnverifiedEmail();
    categoryId = (await createCategory(app, admin, "Subscription tests")).id;
  });

  afterAll(async () => {
    await deleteKeycloakUser(unverified.userId);
    await app.close();
    await db.destroy();
  });

  async function create(name: string, status: Phenomenon["status"] = "published"): Promise<Phenomenon> {
    let phenomenon = await giveColorStops(
      app,
      admin,
      (await http().post("/phenomena").auth(admin, { type: "bearer" }).send(definition(name)).expect(201)).body as Phenomenon,
    );
    for (const next of status === "draft" ? [] : status === "published" ? ["published"] : ["published", "archived"]) {
      phenomenon = await changeStatus(phenomenon, next as Phenomenon["status"]);
    }
    return phenomenon;
  }

  const changeStatus = async (phenomenon: Phenomenon, status: Phenomenon["status"]): Promise<Phenomenon> =>
    (
      await http()
        .put(`/phenomena/${phenomenon.id}/status`)
        .auth(admin, { type: "bearer" })
        .send({ baseRevision: phenomenon.revision, status })
        .expect(200)
    ).body as Phenomenon;

  const put = (phenomenonId: number, regions: Schemas["SubscriptionRegions"], token = user) =>
    http().put(`/accounts/me/subscriptions/${phenomenonId}`).auth(token, { type: "bearer" }).send({ regions });

  const subscribe = async (phenomenonId: number, regions: Schemas["SubscriptionRegions"] = "all", token = user): Promise<Subscription> =>
    (await put(phenomenonId, regions, token).expect(200)).body as Subscription;

  const mine = async (token = user): Promise<Subscription[]> =>
    ((await http().get("/accounts/me/subscriptions").auth(token, { type: "bearer" }).expect(200)).body as Schemas["SubscriptionList"]).items;

  const remove = (phenomenonId: number, token = user) => http().delete(`/accounts/me/subscriptions/${phenomenonId}`).auth(token, { type: "bearer" });

  const unsubscribe = (token: string) => http().post("/subscriptions/unsubscribe").send({ token });

  const accountIdOf = async (token: string) =>
    (await db.selectFrom("account").select("id").where("subject", "=", decodeJwt(token).sub as string).executeTakeFirstOrThrow()).id;

  /** What the database holds for the caller's subscription to the phenomenon. */
  const stored = async (phenomenonId: number, token = user) => {
    const row = await db
      .selectFrom("notification_subscription")
      .selectAll()
      .where("account_id", "=", await accountIdOf(token))
      .where("phenomenon_id", "=", phenomenonId)
      .executeTakeFirst();
    if (!row) {
      return undefined;
    }
    const regions = await db.selectFrom("notification_subscription_region").select("region_id").where("subscription_id", "=", row.id).orderBy("region_id").execute();
    return { ...row, regionIds: regions.map((region) => region.region_id) };
  };

  /** The link a notification mail of the caller's subscription would carry. */
  const linkOf = async (phenomenonId: number, token = user) => {
    const row = await stored(phenomenonId, token);
    if (!row) {
      throw new Error("No such subscription.");
    }
    return buildUnsubscribeToken(testUnsubscribeTokenSecret, row);
  };

  describe("following a phenomenon", () => {
    it("follows all its regions, stored as all rather than as a list", async () => {
      const phenomenon = await create("Followed in all regions");
      const subscription = await subscribe(phenomenon.id);
      expect(subscription).toEqual({
        phenomenonId: phenomenon.id,
        phenomenonName: "Followed in all regions",
        regions: "all",
        createdAt: subscription.createdAt,
        updatedAt: subscription.createdAt,
      });
      expect(Number.isNaN(Date.parse(subscription.createdAt))).toBe(false);
      expect(await stored(phenomenon.id)).toMatchObject({ all_regions: true, regionIds: [] });
    });

    it("follows chosen regions of the current partition, a region listed twice counting once", async () => {
      const phenomenon = await create("Followed in some regions");
      expect((await subscribe(phenomenon.id, [4, 1, 4])).regions).toEqual([1, 4]);
      expect(await stored(phenomenon.id)).toMatchObject({ all_regions: false, regionIds: [1, 4] });
    });

    it("replaces the regions of an existing subscription, keeping when it started and the link of its mails", async () => {
      const phenomenon = await create("Followed, then changed");
      const first = await subscribe(phenomenon.id, [1]);
      const link = await linkOf(phenomenon.id);
      const { nonce } = (await stored(phenomenon.id))!;

      const some = await subscribe(phenomenon.id, [3, 4]);
      expect(some).toMatchObject({ regions: [3, 4], createdAt: first.createdAt });
      expect(new Date(some.updatedAt).getTime()).toBeGreaterThan(new Date(first.updatedAt).getTime());
      const all = await subscribe(phenomenon.id, "all");
      expect(all).toMatchObject({ regions: "all", createdAt: first.createdAt });

      expect(await stored(phenomenon.id)).toMatchObject({ all_regions: true, regionIds: [], nonce });
      expect(await linkOf(phenomenon.id)).toBe(link);
      const count = await db.selectFrom("notification_subscription").select((eb) => eb.fn.countAll<string>().as("n")).where("phenomenon_id", "=", phenomenon.id).executeTakeFirstOrThrow();
      expect(Number(count.n)).toBe(1);
    });

    it("refuses a region that is not in the current partition, pointing at it, changing nothing", async () => {
      const phenomenon = await create("Followed with a wrong region");
      await subscribe(phenomenon.id, [1]);
      const before = await stored(phenomenon.id);
      for (const [regions, path] of [
        [[1, 2], "/regions/1"],
        [[99, 1], "/regions/0"],
      ] as const) {
        const response = await put(phenomenon.id, [...regions]).expect(400);
        expect(response.body).toMatchObject({ code: "region_not_found", details: { path } });
      }
      expect(await stored(phenomenon.id)).toEqual(before);

      const fresh = await create("Never followed: wrong region");
      await put(fresh.id, [2]).expect(400);
      expect(await stored(fresh.id)).toBeUndefined();
    });

    it("refuses an empty list of regions, or something that is not one", async () => {
      const phenomenon = await create("Followed with no regions");
      for (const regions of [[], "some", [0], ["1"]]) {
        const response = await put(phenomenon.id, regions as never).expect(400);
        expect(response.body).toMatchObject({ code: "invalid_request" });
      }
      expect(await stored(phenomenon.id)).toBeUndefined();
    });

    it("answers 404 for a phenomenon the caller cannot see, and 409 to an admin for a draft or an archived one", async () => {
      const draft = await create("Not followed: draft", "draft");
      const archived = await create("Not followed: archived", "archived");
      for (const phenomenon of [draft, archived]) {
        expect((await put(phenomenon.id, "all").expect(404)).body).toMatchObject({ code: "phenomenon_not_found" });
        expect((await put(phenomenon.id, "all", admin).expect(409)).body).toMatchObject({ code: "phenomenon_not_accepting_subscriptions" });
        expect(await stored(phenomenon.id)).toBeUndefined();
        expect(await stored(phenomenon.id, admin)).toBeUndefined();
      }
      expect((await put(999_999, "all").expect(404)).body).toMatchObject({ code: "phenomenon_not_found" });
      expect((await put(999_999, "all", admin).expect(404)).body).toMatchObject({ code: "phenomenon_not_found" });
    });

    it("refuses an account whose email is not verified, storing nothing", async () => {
      expect(decodeJwt(unverified.token)).toMatchObject({ email_verified: false });
      const phenomenon = await create("Not followed: unverified email");
      expect((await put(phenomenon.id, "all", unverified.token).expect(403)).body).toMatchObject({ code: "email_not_verified" });
      const count = await db.selectFrom("notification_subscription").select((eb) => eb.fn.countAll<string>().as("n")).where("phenomenon_id", "=", phenomenon.id).executeTakeFirstOrThrow();
      expect(Number(count.n)).toBe(0);
    });

    it("is allowed to users, analysts and admins, and refused to anonymous visitors", async () => {
      const phenomenon = await create("Followed by every role");
      for (const token of [user, analyst, admin]) {
        expect((await subscribe(phenomenon.id, [3], token)).regions).toEqual([3]);
      }
      await http().put(`/accounts/me/subscriptions/${phenomenon.id}`).send({ regions: "all" }).expect(401);
    });
  });

  describe("listing my subscriptions", () => {
    it("lists only the caller's, by phenomenon name", async () => {
      const zeta = await create("zeta, listed last");
      const alpha = await create("Alpha, listed first");
      const others = await create("Followed by someone else only");
      await subscribe(zeta.id, [3], otherUser);
      await subscribe(zeta.id, "all", otherUser);
      await subscribe(alpha.id, [1, 3], otherUser);
      await subscribe(others.id, "all", user);

      const listed = await mine(otherUser);
      expect(listed.map((subscription) => subscription.phenomenonName)).toEqual(["Alpha, listed first", "zeta, listed last"]);
      expect(listed.map((subscription) => subscription.regions)).toEqual([[1, 3], "all"]);
      expect((await mine(user)).map((subscription) => subscription.phenomenonId)).not.toContain(alpha.id);
    });

    it("hides a subscription to an archived phenomenon, keeps it, and lists it again once it is republished", async () => {
      let phenomenon = await create("Archived while followed");
      await subscribe(phenomenon.id, [4], analyst);
      await subscribe(phenomenon.id, [1], admin);
      phenomenon = await changeStatus(phenomenon, "archived");

      expect((await mine(analyst)).map((subscription) => subscription.phenomenonId)).not.toContain(phenomenon.id);
      expect(await stored(phenomenon.id, analyst)).toMatchObject({ regionIds: [4] });
      // An admin sees archived phenomena, and so their own subscriptions to them.
      expect((await mine(admin)).find((subscription) => subscription.phenomenonId === phenomenon.id)).toMatchObject({ regions: [1] });

      await changeStatus(phenomenon, "published");
      expect((await mine(analyst)).find((subscription) => subscription.phenomenonId === phenomenon.id)).toMatchObject({ regions: [4] });
    });

    it("is refused to anonymous visitors", async () => {
      await http().get("/accounts/me/subscriptions").expect(401);
    });
  });

  describe("stopping following a phenomenon", () => {
    it("deletes the caller's subscription and its regions, then answers 404", async () => {
      const phenomenon = await create("Followed, then left");
      await subscribe(phenomenon.id, [1, 3]);
      const { id } = (await stored(phenomenon.id))!;
      await remove(phenomenon.id).expect(204);
      expect(await stored(phenomenon.id)).toBeUndefined();
      expect(await db.selectFrom("notification_subscription_region").selectAll().where("subscription_id", "=", id).execute()).toEqual([]);
      expect((await remove(phenomenon.id).expect(404)).body).toMatchObject({ code: "subscription_not_found" });
    });

    it("works whatever the phenomenon's status", async () => {
      const phenomenon = await create("Left once archived");
      await subscribe(phenomenon.id);
      await changeStatus(phenomenon, "archived");
      await remove(phenomenon.id).expect(204);
    });

    it("never touches another account's subscription", async () => {
      const phenomenon = await create("Followed by the other user");
      await subscribe(phenomenon.id, "all", otherUser);
      expect((await remove(phenomenon.id).expect(404)).body).toMatchObject({ code: "subscription_not_found" });
      expect(await stored(phenomenon.id, otherUser)).toBeDefined();
    });

    it("answers 404 for a phenomenon that does not exist, and 401 to anonymous visitors", async () => {
      expect((await remove(999_999).expect(404)).body).toMatchObject({ code: "subscription_not_found" });
      await http().delete("/accounts/me/subscriptions/1").expect(401);
    });

    it("makes the link of its mails useless", async () => {
      const phenomenon = await create("Left, link dead");
      await subscribe(phenomenon.id);
      const link = await linkOf(phenomenon.id);
      await remove(phenomenon.id).expect(204);
      expect((await unsubscribe(link).expect(404)).body).toMatchObject({ code: "subscription_not_found" });
    });
  });

  describe("unsubscribing through a mail's link", () => {
    it("deletes the subscription without signing in, once", async () => {
      const phenomenon = await create("Unsubscribed by link");
      await subscribe(phenomenon.id, [1]);
      const link = await linkOf(phenomenon.id);
      await unsubscribe(link).expect(204);
      expect(await stored(phenomenon.id)).toBeUndefined();
      expect((await unsubscribe(link).expect(404)).body).toMatchObject({ code: "subscription_not_found" });
    });

    it("ignores the bearer token of a person signed in as another account, or a broken one", async () => {
      const phenomenon = await create("Unsubscribed while signed in as someone else");
      await subscribe(phenomenon.id, "all", user);
      await subscribe(phenomenon.id, "all", otherUser);

      await http().post("/subscriptions/unsubscribe").auth(otherUser, { type: "bearer" }).send({ token: await linkOf(phenomenon.id, user) }).expect(204);
      expect(await stored(phenomenon.id, user)).toBeUndefined();
      expect(await stored(phenomenon.id, otherUser)).toBeDefined();

      await http().post("/subscriptions/unsubscribe").auth("not-a-token", { type: "bearer" }).send({ token: await linkOf(phenomenon.id, otherUser) }).expect(204);
      expect(await stored(phenomenon.id, otherUser)).toBeUndefined();
    });

    it("keeps working after the subscription's regions change", async () => {
      const phenomenon = await create("Unsubscribed after a change");
      await subscribe(phenomenon.id, [1]);
      const link = await linkOf(phenomenon.id);
      await subscribe(phenomenon.id, [3, 4]);
      await unsubscribe(link).expect(204);
    });

    it("answers 404 for a wrong signature, another secret, an unknown subscription or a subscription made again", async () => {
      const phenomenon = await create("Not unsubscribed by a bad link");
      await subscribe(phenomenon.id);
      const row = (await stored(phenomenon.id))!;
      const link = await linkOf(phenomenon.id);
      const signature = link.split(".")[1] as string;
      const tampered = `${row.id}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;

      for (const token of [
        tampered,
        buildUnsubscribeToken("another-secret", row),
        buildUnsubscribeToken(testUnsubscribeTokenSecret, { id: 999_999, nonce: row.nonce }),
        `${row.id}`,
        "not a token",
        "9999999999.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      ]) {
        expect((await unsubscribe(token).expect(404)).body).toMatchObject({ code: "subscription_not_found" });
      }
      expect(await stored(phenomenon.id)).toBeDefined();

      // Deleted and made again, it has a new id and a new nonce, so the old link is dead.
      await remove(phenomenon.id).expect(204);
      await subscribe(phenomenon.id);
      expect((await unsubscribe(link).expect(404)).body).toMatchObject({ code: "subscription_not_found" });
      expect(await stored(phenomenon.id)).toBeDefined();
    });

    it("refuses a body that does not match the contract", async () => {
      for (const body of [{}, { token: "" }, { token: "x".repeat(257) }]) {
        expect((await http().post("/subscriptions/unsubscribe").send(body).expect(400)).body).toMatchObject({ code: "invalid_request" });
      }
    });
  });

  describe("an account deleted", () => {
    it("takes its subscriptions and their regions with it", async () => {
      const phenomenon = await create("Followed by an account deleted");
      const someone = await db
        .insertInto("account")
        .values({ subject: randomUUID() })
        .returning("id")
        .executeTakeFirstOrThrow();
      const { id } = await db
        .insertInto("notification_subscription")
        .values({ account_id: someone.id, phenomenon_id: phenomenon.id, all_regions: false, nonce: "n".repeat(43) })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db.insertInto("notification_subscription_region").values({ subscription_id: id, region_id: 1 }).execute();

      await db.deleteFrom("account").where("id", "=", someone.id).execute();
      expect(await db.selectFrom("notification_subscription").selectAll().where("id", "=", id).execute()).toEqual([]);
      expect(await db.selectFrom("notification_subscription_region").selectAll().where("subscription_id", "=", id).execute()).toEqual([]);
    });
  });
});
