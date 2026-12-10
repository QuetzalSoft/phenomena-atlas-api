import { randomUUID } from "node:crypto";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { decodeJwt } from "jose";
import { type Kysely, sql } from "kysely";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Schemas } from "../src/libs/api/contract.js";
import { createDatabase, type Database } from "../src/libs/db/database.js";
import { TransactionManager } from "../src/libs/db/transaction-manager.js";
import { JobQueue } from "../src/libs/jobs/job-queue.js";
import type { MailMessage, MailSender } from "../src/libs/mail/mail-message.js";
import { IndexAlertDetector, notificationDeliveryQueue } from "../src/modules/notification/database/index-alert-detector.js";
import { IndexAlertJobs, indexAlertCheckQueue } from "../src/modules/notification/database/index-alert.jobs.js";
import { NotificationDeliverer } from "../src/modules/notification/database/notification-deliverer.js";
import type { NotificationJobOptions } from "../src/modules/notification/notification.di-tokens.js";
import { buildUnsubscribeToken } from "../src/modules/notification/notification.public.js";
import type { PhenomenonIndexCalculatorPort } from "../src/modules/phenomenon/database/phenomenon-index.calculator.port.js";
import { PhenomenonIndexRebuildRequests } from "../src/modules/phenomenon/database/phenomenon-index-rebuild.requests.js";
import { PhenomenonIndexRebuilder } from "../src/modules/phenomenon/database/phenomenon-index.rebuilder.js";
import { weightingKey } from "../src/modules/phenomenon/database/weighting-expression.sql.js";
import type { WeightingExpression } from "../src/modules/phenomenon/domain/weighting-expression.js";
import { PHENOMENON_INDEX_CALCULATOR } from "../src/modules/phenomenon/phenomenon.di-tokens.js";
import { signInAs } from "./support/accounts.js";
import { startTestApp, testUnsubscribeTokenSecret, testWebOrigin } from "./support/app.js";
import { createIsolatedDatabase } from "./support/database.js";
import { waitForMailTo } from "./support/mailpit.js";
import { count, createAuthor, fileReports, insertPhenomenon, number, operation, population, seedPartition, victims } from "./support/phenomenon-index.js";

// Notifying subscribers when a region's index worsens (ADR 0029). The application runs without
// job workers, so each step is called here in order: the live computation, the check it queues,
// and the delivery the check queues. It has a database of its own, with the four regions of the
// index specs: Centro (1), Norte (2), Vacío (3, no population) and Oeste (4). The test changing
// the partition runs last, since it changes it for every phenomenon here.
//
// Mail goes to the test Mailpit, to addresses of this spec alone; tests that make the server
// refuse a mail, or count mail, use a deliverer of their own over a sender kept in memory.

type Alert = { region_id: number; previous_value: number; new_value: number };

/** Remembers each mail, and refuses the next `failures` of them. */
class MemorySender implements MailSender {
  readonly sent: MailMessage[] = [];
  failures = 0;

  send(message: MailMessage): Promise<void> {
    if (this.failures > 0) {
      this.failures -= 1;
      return Promise.reject(new Error("The server refused the mail."));
    }
    this.sent.push(message);
    return Promise.resolve();
  }
}

describe("index alerts", { timeout: 60_000 }, () => {
  let app: NestExpressApplication;
  let db: Kysely<Database>;
  let databaseUrl: string;
  let calculator: PhenomenonIndexCalculatorPort;
  let detector: IndexAlertDetector;
  let deliverer: NotificationDeliverer;
  let transactions: TransactionManager;
  let author: string;
  const http = () => request(app.getHttpServer());
  const options: NotificationJobOptions = { enabled: true, dailyMailLimit: 300, webBaseUrl: testWebOrigin };

  beforeAll(async () => {
    databaseUrl = await createIsolatedDatabase("index_alerts");
    db = createDatabase(databaseUrl);
    await seedPartition(db);
    app = await startTestApp({ DATABASE_URL: databaseUrl });
    calculator = app.get(PHENOMENON_INDEX_CALCULATOR, { strict: false });
    detector = app.get(IndexAlertDetector, { strict: false });
    deliverer = app.get(NotificationDeliverer, { strict: false });
    transactions = app.get(TransactionManager, { strict: false });
    author = await createAuthor(db);
  });

  afterAll(async () => {
    await app.close();
    await db.destroy();
  });

  /** A deliverer of the test's own, over that sender and with those options. */
  const delivererWith = (sender: MailSender, overrides: Partial<NotificationJobOptions> = {}) =>
    new NotificationDeliverer(transactions, sender, testUnsubscribeTokenSecret, { ...options, ...overrides });

  /** A published phenomenon with notification settings, by its id. Stops increase unless given; refreshed hourly. */
  const phenomenon = async ({
    weighting = count,
    stops = [0, 10],
    threshold = 2,
    windowMinutes = 60,
    refreshIntervalMinutes = 60,
    floorStop = null,
  }: {
    weighting?: WeightingExpression;
    stops?: number[];
    threshold?: number | null;
    windowMinutes?: number;
    refreshIntervalMinutes?: number;
    floorStop?: number | null;
  } = {}) => {
    const id = await insertPhenomenon(db, weighting);
    await db
      .updateTable("phenomenon")
      .set({
        refresh_interval_minutes: refreshIntervalMinutes,
        index_color_stops: stops,
        notification_threshold: threshold,
        notification_window_minutes: threshold === null ? null : windowMinutes,
        notification_floor_stop: floorStop,
      })
      .where("id", "=", id)
      .execute();
    return id;
  };

  /** That many reports in each region. */
  const report = (phenomenonId: number, perRegion: Record<number, number>) =>
    fileReports(
      db,
      author,
      phenomenonId,
      Object.entries(perRegion).flatMap(([region, n]) => Array.from({ length: n }, () => [Number(region), { victims: 1 }] as [number, Record<string, unknown>])),
    );

  const lastSnapshotOf = (phenomenonId: number) =>
    db
      .selectFrom("phenomenon_index_snapshot")
      .select(["id", "weighting_key", "partition_version"])
      .where("phenomenon_id", "=", phenomenonId)
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();

  /** A live computation, then the check of the snapshot it saved. Returns the snapshot's id. */
  const computeAndCheck = async (phenomenonId: number) => {
    await calculator.recompute(phenomenonId);
    const { id } = await lastSnapshotOf(phenomenonId);
    await detector.check(phenomenonId, id);
    return id;
  };

  const alertsOf = async (snapshotId: number): Promise<Alert[]> =>
    db.selectFrom("snapshot_alert").select(["region_id", "previous_value", "new_value"]).where("snapshot_id", "=", snapshotId).orderBy("region_id").execute();

  const stateOf = (phenomenonId: number) =>
    db.selectFrom("region_alert_state").selectAll().where("phenomenon_id", "=", phenomenonId).orderBy("region_id").execute();

  /** Moves the phenomenon's snapshots so far into the past, as if computed that long ago. */
  const computedEarlier = (phenomenonId: number, interval: string) =>
    db
      .updateTable("phenomenon_index_snapshot")
      .set({ computed_at: sql<Date>`computed_at - ${interval}::interval` })
      .where("phenomenon_id", "=", phenomenonId)
      .execute();

  /** Moves the regions' notified times that far into the past, as if a window went by since. */
  const notifiedEarlier = (phenomenonId: number, minutes: number) =>
    db
      .updateTable("region_alert_state")
      .set({ notified_at: sql<Date>`notified_at - make_interval(mins => ${minutes})` })
      .where("phenomenon_id", "=", phenomenonId)
      .execute();

  const checkJobsOf = async (phenomenonId: number) =>
    (
      await sql<{ data: { phenomenonId: number; snapshotId: number } }>`
        SELECT data FROM pgboss.job WHERE name = ${indexAlertCheckQueue} AND (data->>'phenomenonId')::integer = ${phenomenonId} ORDER BY created_on
      `.execute(db)
    ).rows.map((row) => row.data);

  /** An account with an address of this spec alone, in that language, by its id and address. */
  const account = async (locale: "es" | "en" = "es") => {
    const email = `alerts-${randomUUID()}@tests.phenomena-atlas.local`;
    const { id } = await db.insertInto("account").values({ subject: randomUUID(), email, locale }).returning("id").executeTakeFirstOrThrow();
    return { id, email };
  };

  /** A subscription to all regions, or to those. */
  const subscribe = async (accountId: string, phenomenonId: number, regions: number[] | "all" = "all") => {
    const subscription = await db
      .insertInto("notification_subscription")
      .values({ account_id: accountId, phenomenon_id: phenomenonId, all_regions: regions === "all", nonce: randomUUID() })
      .returning(["id", "nonce"])
      .executeTakeFirstOrThrow();
    if (regions !== "all") {
      await db
        .insertInto("notification_subscription_region")
        .values(regions.map((region_id) => ({ subscription_id: subscription.id, region_id })))
        .execute();
    }
    return subscription;
  };

  const deliveriesOf = (accountId: string) =>
    db.selectFrom("notification_delivery").select(["id", "snapshot_id", "sent_at"]).where("account_id", "=", accountId).orderBy("id").execute();

  describe("the live computation", () => {
    it("records the weighting key in its snapshot and queues the check in its own transaction", async () => {
      const id = await phenomenon();
      await calculator.recompute(id);

      const snapshot = await lastSnapshotOf(id);
      expect(snapshot.weighting_key).toBe(weightingKey(count, [victims]));
      expect(await checkJobsOf(id)).toEqual([{ phenomenonId: id, snapshotId: snapshot.id }]);
    });

    it("queues nothing when it rolls back", async () => {
      const id = await phenomenon();
      await expect(
        transactions.run(async () => {
          await calculator.recompute(id);
          throw new Error("Rolled back.");
        }),
      ).rejects.toThrow("Rolled back.");
      expect(await checkJobsOf(id)).toEqual([]);
    });
  });

  describe("detecting", () => {
    it("records a worsening once, with the best value of the window as the previous one, and queues its delivery", async () => {
      const id = await phenomenon();
      await computeAndCheck(id);
      await report(id, { 1: 3, 4: 1 });
      const snapshotId = await computeAndCheck(id);

      expect(await alertsOf(snapshotId)).toEqual([{ region_id: 1, previous_value: 0, new_value: 3 }]);
      const [state] = await stateOf(id);
      expect(state).toMatchObject({ region_id: 1, partition_version: 1, notified_value: 3, weighting_key: weightingKey(count, [victims]) });
      const { rows } = await sql<{ data: unknown }>`SELECT data FROM pgboss.job WHERE name = ${notificationDeliveryQueue} AND (data->>'snapshotId')::integer = ${snapshotId}`.execute(db);
      expect(rows.map((row) => row.data)).toEqual([{ snapshotId }]);

      // A retried check of the same snapshot is skipped.
      expect(await detector.check(id, snapshotId)).toBe("already-checked");
      expect(await alertsOf(snapshotId)).toHaveLength(1);
    });

    it("notifies the region again only once it worsens by the threshold beyond its notified value", async () => {
      const id = await phenomenon();
      await computeAndCheck(id);
      await report(id, { 1: 3 });
      await computeAndCheck(id);

      await report(id, { 1: 1 });
      expect(await alertsOf(await computeAndCheck(id))).toEqual([]);
      // Unchanged too.
      expect(await alertsOf(await computeAndCheck(id))).toEqual([]);

      await report(id, { 1: 1 });
      expect(await alertsOf(await computeAndCheck(id))).toEqual([{ region_id: 1, previous_value: 0, new_value: 5 }]);
      expect((await stateOf(id))[0]?.notified_value).toBe(5);
    });

    it("notifies the region again a whole window after it was notified", async () => {
      const id = await phenomenon();
      await computeAndCheck(id);
      await report(id, { 1: 3 });
      await computeAndCheck(id);
      expect(await alertsOf(await computeAndCheck(id))).toEqual([]);

      await notifiedEarlier(id, 60);
      expect(await alertsOf(await computeAndCheck(id))).toEqual([{ region_id: 1, previous_value: 0, new_value: 3 }]);
    });

    it("compares nothing older than the window and one refresh interval", async () => {
      const id = await phenomenon();
      await computeAndCheck(id);
      await computedEarlier(id, "121 minutes");
      await report(id, { 1: 3 });
      expect(await alertsOf(await computeAndCheck(id))).toEqual([]);
    });

    it("compares the previous computation when it finished just over a window before (ADR 0034)", async () => {
      // A computation never finishes exactly on schedule: two of them every 5 minutes can be
      // a few hundred milliseconds more than a 5 minute window apart.
      const id = await phenomenon({ windowMinutes: 5, refreshIntervalMinutes: 5 });
      await computeAndCheck(id);
      await computedEarlier(id, "5 minutes 180 milliseconds");
      await report(id, { 1: 3 });
      expect(await alertsOf(await computeAndCheck(id))).toEqual([{ region_id: 1, previous_value: 0, new_value: 3 }]);
    });

    it("reaches beyond the window only for the last computation before the new one", async () => {
      const id = await phenomenon();
      await computeAndCheck(id);
      await computedEarlier(id, "10 minutes");
      await report(id, { 1: 1 });
      await computeAndCheck(id);
      // Both outside the window, both within one refresh interval more: Centro was 0, then 1.
      await computedEarlier(id, "80 minutes");
      await report(id, { 1: 2 });
      expect(await alertsOf(await computeAndCheck(id))).toEqual([{ region_id: 1, previous_value: 1, new_value: 3 }]);
    });

    it("does not compare a computation with one made under another weighting function", async () => {
      const id = await phenomenon();
      await computeAndCheck(id);
      await report(id, { 1: 3 });
      await computeAndCheck(id);

      const doubled = operation("multiply", count, number(2));
      await db.updateTable("phenomenon").set({ weighting_function: JSON.stringify(doubled), revision: 3 }).where("id", "=", id).execute();
      await report(id, { 1: 3 });
      const snapshotId = await computeAndCheck(id);
      expect((await lastSnapshotOf(id)).weighting_key).toBe(weightingKey(doubled, [victims]));
      expect(await alertsOf(snapshotId)).toEqual([]);

      // Comparable again from there, and the state recorded under the previous key counts as none.
      await report(id, { 1: 1 });
      expect(await alertsOf(await computeAndCheck(id))).toEqual([{ region_id: 1, previous_value: 12, new_value: 14 }]);
    });

    it("never notifies a region without index", async () => {
      const perCapita = operation("multiply", operation("divide", count, population), number(100));
      const id = await phenomenon({ weighting: perCapita });
      await computeAndCheck(id);
      await report(id, { 3: 5, 4: 1 });
      const snapshotId = await computeAndCheck(id);
      expect(await alertsOf(snapshotId)).toEqual([{ region_id: 4, previous_value: 0, new_value: 5 }]);
    });

    it("goes down when the color stops decrease", async () => {
      const id = await phenomenon({ weighting: operation("subtract", number(10), count), stops: [10, 0] });
      await computeAndCheck(id);
      await report(id, { 2: 3 });
      expect(await alertsOf(await computeAndCheck(id))).toEqual([{ region_id: 2, previous_value: 10, new_value: 7 }]);
    });

    it("needs the floor stop reached", async () => {
      const id = await phenomenon({ stops: [0, 5, 10], floorStop: 1 });
      await computeAndCheck(id);
      await report(id, { 1: 3 });
      expect(await alertsOf(await computeAndCheck(id))).toEqual([]);
      await report(id, { 1: 3 });
      expect(await alertsOf(await computeAndCheck(id))).toEqual([{ region_id: 1, previous_value: 0, new_value: 6 }]);
    });

    it("records the check of a phenomenon without notification settings, and nothing else", async () => {
      const id = await phenomenon({ threshold: null });
      await computeAndCheck(id);
      await report(id, { 1: 5 });
      const snapshotId = await computeAndCheck(id);
      expect(await db.selectFrom("snapshot_alert_check").select("snapshot_id").where("snapshot_id", "=", snapshotId).executeTakeFirst()).toBeDefined();
      expect(await alertsOf(snapshotId)).toEqual([]);
      expect(await stateOf(id)).toEqual([]);
    });
  });

  describe("rebuilding the history", () => {
    it("queues no check, writes the weighting key in its snapshots and keeps the regions' state", async () => {
      const id = await phenomenon();
      await computeAndCheck(id);
      await report(id, { 1: 3 });
      await computeAndCheck(id);
      const state = await stateOf(id);
      const jobs = await checkJobsOf(id);

      const { rows } = await sql<{ day: string }>`SELECT ((now() AT TIME ZONE 'America/Mexico_City')::date - 2)::text AS day`.execute(db);
      const day = (rows[0] as { day: string }).day;
      await db
        .insertInto("incident_report")
        .values({ phenomenon_id: id, region_id: 2, author_account_id: author, occurred_on: day, characteristic_values: JSON.stringify({ victims: 1 }) })
        .execute();
      expect(await app.get(PhenomenonIndexRebuildRequests, { strict: false }).request(id, day)).toBe(true);
      expect(await app.get(PhenomenonIndexRebuilder, { strict: false }).rebuild(id)).toBe("rebuilt");

      expect(await checkJobsOf(id)).toEqual(jobs);
      const rebuilt = await db.selectFrom("phenomenon_index_snapshot").select("weighting_key").where("phenomenon_id", "=", id).where("rebuilt", "=", true).execute();
      expect(rebuilt.length).toBeGreaterThan(0);
      expect(rebuilt.every((snapshot) => snapshot.weighting_key === weightingKey(count, [victims]))).toBe(true);
      expect(await stateOf(id)).toEqual(state);

      // And the next live computation finds nothing new.
      expect(await alertsOf(await computeAndCheck(id))).toEqual([]);
    });
  });

  describe("delivering", () => {
    it("mails each account following an alerted region once, the worst first, in its language", async () => {
      const id = await phenomenon();
      const everything = await account("en");
      const centro = await account("es");
      const norte = await account("es");
      const all = await subscribe(everything.id, id, "all");
      const some = await subscribe(centro.id, id, [1, 2]);
      await subscribe(norte.id, id, [2]);
      await computeAndCheck(id);
      await report(id, { 1: 3, 4: 5 });
      const snapshotId = await computeAndCheck(id);

      expect(await deliverer.deliver(snapshotId)).toEqual({ sent: 2, overLimit: 0 });

      const [english] = await waitForMailTo(everything.email);
      expect(english?.subject).toBe("Gender violence got worse in 2 regions");
      expect(english?.text).toMatch(/- Oeste: 0 -> 5\s+- Centro: 0 -> 3/);
      expect(english?.text).toContain(`${testWebOrigin}/?phenomenon=${id}`);
      expect(english?.text).toContain(`${testWebOrigin}/notifications`);
      expect(english?.text).toContain(`${testWebOrigin}/unsubscribe?token=${encodeURIComponent(buildUnsubscribeToken(testUnsubscribeTokenSecret, all))}`);
      const [spanish] = await waitForMailTo(centro.email);
      expect(spanish?.subject).toBe("Gender violence empeoró en una región");
      expect(spanish?.text).toContain("- Centro: 0 -> 3");
      expect(spanish?.text).not.toContain("Oeste");
      expect(spanish?.text).toContain(`/unsubscribe?token=${encodeURIComponent(buildUnsubscribeToken(testUnsubscribeTokenSecret, some))}`);

      const regions = await db
        .selectFrom("notification_delivery_region as r")
        .innerJoin("notification_delivery as d", "d.id", "r.delivery_id")
        .select(["r.position", "r.region_id", "r.previous_value", "r.new_value"])
        .where("d.account_id", "=", everything.id)
        .orderBy("r.position")
        .execute();
      expect(regions).toEqual([
        { position: 0, region_id: 4, previous_value: 0, new_value: 5 },
        { position: 1, region_id: 1, previous_value: 0, new_value: 3 },
      ]);
      expect((await deliveriesOf(everything.id))[0]?.sent_at).toBeInstanceOf(Date);
      expect(await deliveriesOf(norte.id)).toEqual([]);

      // A retried delivery mails nobody twice.
      expect(await deliverer.deliver(snapshotId)).toEqual({ sent: 0, overLimit: 0 });
      expect(await waitForMailTo(everything.email, 2, 1_000)).toHaveLength(1);
    });

    it("sends again, after a refusal, only the mail the server refused", async () => {
      const id = await phenomenon();
      const first = await account();
      const second = await account();
      await subscribe(first.id, id);
      await subscribe(second.id, id);
      await computeAndCheck(id);
      await report(id, { 1: 3 });
      const snapshotId = await computeAndCheck(id);

      const sender = new MemorySender();
      const refusing = delivererWith(sender);
      sender.failures = 1;
      await expect(refusing.deliver(snapshotId)).rejects.toThrow("The server refused the mail.");
      expect(await deliveriesOf(first.id)).toEqual([]);

      expect(await refusing.deliver(snapshotId)).toEqual({ sent: 2, overLimit: 0 });
      expect(await refusing.deliver(snapshotId)).toEqual({ sent: 0, overLimit: 0 });
      expect(sender.sent.map((mail) => mail.to)).toEqual([first.email, second.email]);
      expect(await deliveriesOf(first.id)).toHaveLength(1);
      expect(await deliveriesOf(second.id)).toHaveLength(1);
    });

    it("stops at the daily limit, and the next send of the day does too", async () => {
      const id = await phenomenon();
      const accounts = [await account(), await account(), await account()];
      for (const { id: accountId } of accounts) {
        await subscribe(accountId, id);
      }
      await computeAndCheck(id);
      await report(id, { 1: 3 });
      const snapshotId = await computeAndCheck(id);
      const { today } = await db.selectFrom("notification_delivery").select((eb) => eb.fn.countAll<string>().as("today")).executeTakeFirstOrThrow();

      const sender = new MemorySender();
      const limited = delivererWith(sender, { dailyMailLimit: Number(today) + 1 });
      expect(await limited.deliver(snapshotId)).toEqual({ sent: 1, overLimit: 2 });
      expect(await limited.deliver(snapshotId)).toEqual({ sent: 0, overLimit: 2 });
      expect(sender.sent).toHaveLength(1);
    });

    it("turned off, checks and mails nothing", async () => {
      const id = await phenomenon();
      const follower = await account();
      await subscribe(follower.id, id);
      await calculator.recompute(id);
      await report(id, { 1: 3 });
      await calculator.recompute(id);
      const snapshot = await lastSnapshotOf(id);

      const sender = new MemorySender();
      const off = new IndexAlertJobs(app.get(JobQueue, { strict: false }), detector, delivererWith(sender), { ...options, enabled: false });
      await off.check({ phenomenonId: id, snapshotId: snapshot.id });
      expect(await db.selectFrom("snapshot_alert_check").select("snapshot_id").where("phenomenon_id", "=", id).execute()).toEqual([]);

      await detector.check(id, snapshot.id);
      await off.deliver(snapshot.id);
      expect(sender.sent).toEqual([]);
      expect(await deliveriesOf(follower.id)).toEqual([]);
    });
  });

  describe("listing my notifications", () => {
    type Page = Schemas["NotificationPage"];
    let token: string;
    let other: string;
    let accountId: string;
    let first: number;
    let second: number;

    beforeAll(async () => {
      token = await signInAs("erin", "user", databaseUrl);
      other = await signInAs("frank", "user", databaseUrl);
      accountId = (await db.selectFrom("account").select("id").where("subject", "=", decodeJwt(token).sub as string).executeTakeFirstOrThrow()).id;
      // Only an account with an address is mailed; the sender here keeps the mail in memory.
      await db.updateTable("account").set({ email: "erin@tests.phenomena-atlas.local" }).where("id", "=", accountId).execute();
      first = await phenomenon();
      second = await phenomenon();
      await db.updateTable("phenomenon").set({ name: "Robberies" }).where("id", "=", second).execute();
      await subscribe(accountId, first, [1]);
      await subscribe(accountId, second);
      const sender = new MemorySender();
      for (const id of [first, second]) {
        await computeAndCheck(id);
      }
      for (const perRegion of [{ 1: 3 }, { 1: 2, 4: 3 }] as Record<number, number>[]) {
        for (const id of [first, second]) {
          await report(id, perRegion);
          await delivererWith(sender).deliver(await computeAndCheck(id));
        }
      }
      // Taken and not sent: not one of the account's notifications.
      await db.insertInto("notification_delivery").values({ account_id: accountId, phenomenon_id: first, snapshot_id: 999_999, computed_at: new Date() }).execute();
    });

    const list = (query: Record<string, string | number> = {}, as = token) =>
      http().get("/accounts/me/notifications").query(query).auth(as, { type: "bearer" });

    it("lists the mails sent, most recently sent first, with their regions in the mail's order", async () => {
      const { body } = (await list().expect(200)) as { body: Page };
      expect(body.items.map((item) => item.phenomenonName)).toEqual(["Robberies", "Gender violence", "Robberies", "Gender violence"]);
      expect(body.items[0]?.regions).toEqual([
        { regionId: 1, previousValue: 0, newValue: 5 },
        { regionId: 4, previousValue: 0, newValue: 3 },
      ]);
      expect(body.items[1]?.regions).toEqual([{ regionId: 1, previousValue: 0, newValue: 5 }]);
      expect(body.items[0]?.phenomenonId).toBe(second);
      expect(Date.parse(body.items[0]?.sentAt ?? "")).toBeGreaterThanOrEqual(Date.parse(body.items[0]?.computedAt ?? ""));
      expect(body.nextCursor).toBeUndefined();
    });

    it("pages with a cursor, and filters by phenomenon", async () => {
      const page1 = ((await list({ limit: 3 }).expect(200)) as { body: Page }).body;
      expect(page1.items).toHaveLength(3);
      const page2 = ((await list({ limit: 3, cursor: page1.nextCursor as string }).expect(200)) as { body: Page }).body;
      expect(page2.items).toHaveLength(1);
      expect(page2.nextCursor).toBeUndefined();
      const all = ((await list().expect(200)) as { body: Page }).body;
      expect([...page1.items, ...page2.items]).toEqual(all.items);

      const filtered = ((await list({ phenomenonId: first }).expect(200)) as { body: Page }).body;
      expect(filtered.items.map((item) => item.phenomenonId)).toEqual([first, first]);
    });

    it("refuses a cursor it did not return, and shows no one else's", async () => {
      const refused = await list({ cursor: "not-a-cursor" }).expect(400);
      expect((refused.body as Schemas["Error"]).code).toBe("invalid_cursor");
      expect(((await list({}, other).expect(200)) as { body: Page }).body.items).toEqual([]);
    });
  });

  describe("after a new partition version", () => {
    it("does not compare a computation with one made over the previous version", async () => {
      const id = await phenomenon();
      await computeAndCheck(id);
      await report(id, { 1: 3 });
      await computeAndCheck(id);

      await sql`INSERT INTO partition_version (number) VALUES (2)`.execute(db);
      await report(id, { 1: 3 });
      const snapshotId = await computeAndCheck(id);
      expect((await lastSnapshotOf(id)).partition_version).toBe(2);
      expect(await alertsOf(snapshotId)).toEqual([]);

      await report(id, { 1: 2 });
      expect(await alertsOf(await computeAndCheck(id))).toEqual([{ region_id: 1, previous_value: 6, new_value: 8 }]);
    });
  });
});
