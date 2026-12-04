import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Schemas } from "../src/libs/api/contract.js";
import { signInAs } from "./support/accounts.js";
import { startTestApp } from "./support/app.js";
import { createCategory } from "./support/categories.js";
import { giveColorStops } from "./support/phenomena.js";

// grace is the admin who defines phenomena, heidi an analyst and ivan a plain user. No other
// spec creates phenomena, but tests here only assert on the ones they create themselves.

type Definition = Schemas["PhenomenonDefinition"];
type Phenomenon = Schemas["Phenomenon"];
type Characteristic = Schemas["Characteristic"];

const victims: Characteristic = { type: "number", key: "victims", label: "Victims", required: true, retired: false, integer: true, minimum: 0 };
const severity: Characteristic = {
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
const weapon: Characteristic = { type: "boolean", key: "weapon", label: "Weapon involved", required: false, retired: false };

/** sum(severity) / population * 1000 */
const perThousand: Schemas["WeightingExpression"] = {
  kind: "operation",
  operator: "multiply",
  left: {
    kind: "operation",
    operator: "divide",
    left: { kind: "aggregate", function: "sum", characteristicKey: "severity" },
    right: { kind: "population" },
  },
  right: { kind: "number", value: 1000 },
};

// Set once the app is up: publishing needs a category.
let categoryId: number;

const definition = (overrides: Partial<Definition> = {}): Definition => ({
  name: "Gender violence",
  categoryId,
  description: "Reports of gender violence in the metropolitan area.",
  characteristics: [victims, severity, weapon],
  weightingFunction: perThousand,
  ...overrides,
});

describe("phenomena", () => {
  let app: NestExpressApplication;
  let admin: string;
  let analyst: string;
  let user: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await startTestApp();
    [admin, analyst, user] = [await signInAs("grace", "admin"), await signInAs("heidi", "analyst"), await signInAs("ivan", "user")];
    categoryId = (await createCategory(app, admin, "Phenomena tests")).id;
  });

  afterAll(async () => {
    await app.close();
  });

  const create = async (body: Definition = definition()): Promise<Phenomenon> =>
    (await http().post("/phenomena").auth(admin, { type: "bearer" }).send(body).expect(201)).body as Phenomenon;

  /** Gives it color stops first, which publishing needs, so it ends two revisions later. */
  const publish = async (phenomenon: Phenomenon): Promise<Phenomenon> => {
    const ready = await giveColorStops(app, admin, phenomenon);
    return (
      await http()
        .put(`/phenomena/${phenomenon.id}/status`)
        .auth(admin, { type: "bearer" })
        .send({ baseRevision: ready.revision, status: "published" })
        .expect(200)
    ).body as Phenomenon;
  };

  const update = (
    phenomenon: Phenomenon,
    body: Definition & {
      refreshIntervalMinutes?: number;
      indexSmoothing?: { halfLifeMinutes: number; restValue: number } | null;
      indexColorStops?: number[] | null;
      notifications?: Schemas["NotificationSettings"] | null;
      formalComplaint?: Schemas["FormalComplaint"];
    },
    token = admin,
  ) =>
    http()
      .put(`/phenomena/${phenomenon.id}`)
      .auth(token, { type: "bearer" })
      .send({ baseRevision: phenomenon.revision, ...body });

  describe("creating", () => {
    it("stores a draft at revision 1, exactly as defined", async () => {
      const created = await create();
      expect(created).toMatchObject({ ...definition(), status: "draft", revision: 1 });
      expect(created.id).toBeGreaterThan(0);

      const read = await http().get(`/phenomena/${created.id}`).auth(admin, { type: "bearer" }).expect(200);
      expect(read.body).toEqual(created);
    });

    it("starts with a refresh interval of 60 minutes and an index that is not smoothed", async () => {
      expect(await create()).toMatchObject({ refreshIntervalMinutes: 60, indexSmoothing: null });
    });

    it("starts without notifications, even when the body carries some", async () => {
      const body = { ...definition(), notifications: { threshold: 1, windowMinutes: 60 } };
      expect(await create(body as Definition)).toMatchObject({ notifications: null });
    });

    it("keeps a half-built function in a draft", async () => {
      const created = await create(definition({ characteristics: [], weightingFunction: { kind: "blank" } }));
      expect(created.weightingFunction).toEqual({ kind: "blank" });
    });

    it("drops fields the contract does not define", async () => {
      const body = { ...definition(), characteristics: [{ ...weapon, secret: "x" }], weightingFunction: { kind: "population", extra: 1 } };
      const created = await create(body as Definition);
      expect(created.characteristics).toEqual([weapon]);
      expect(created.weightingFunction).toEqual({ kind: "population" });
    });

    it("is refused to analysts, users and anonymous visitors", async () => {
      for (const token of [analyst, user]) {
        const response = await http().post("/phenomena").auth(token, { type: "bearer" }).send(definition()).expect(403);
        expect(response.body).toMatchObject({ code: "forbidden" });
      }
      await http().post("/phenomena").send(definition()).expect(401);
    });

    it("refuses a definition that breaks a rule, pointing at the part at fault", async () => {
      const cases: [Partial<Definition>, string, string][] = [
        [{ characteristics: [weapon, weapon] }, "duplicate_characteristic_key", "/characteristics/1/key"],
        [{ characteristics: [{ ...victims, minimum: 5, maximum: 1 }], weightingFunction: { kind: "population" } }, "invalid_number_range", "/characteristics/0"],
        [{ weightingFunction: { kind: "aggregate", function: "sum", characteristicKey: "ghost" } }, "unknown_characteristic", "/weightingFunction/characteristicKey"],
        [{ weightingFunction: { kind: "aggregate", function: "mean" } }, "invalid_aggregate", "/weightingFunction"],
      ];
      for (const [overrides, code, path] of cases) {
        const response = await http().post("/phenomena").auth(admin, { type: "bearer" }).send(definition(overrides)).expect(400);
        expect(response.body).toMatchObject({ code, details: { path } });
      }
    });

    it("refuses a body that does not match the contract", async () => {
      const response = await http()
        .post("/phenomena")
        .auth(admin, { type: "bearer" })
        .send(definition({ characteristics: [{ ...weapon, key: "Not a key" }] }))
        .expect(400);
      expect(response.body).toMatchObject({ code: "invalid_request" });
    });
  });

  describe("reading", () => {
    it("shows published phenomena to everyone and the rest to admins only", async () => {
      const draft = await create(definition({ name: "Draft only" }));
      const published = await publish(await create(definition({ name: "Published one" })));

      const ids = async (token?: string, status?: string) => {
        let call = http().get("/phenomena");
        if (status) call = call.query({ status });
        if (token) call = call.auth(token, { type: "bearer" });
        return ((await call.expect(200)).body as Schemas["PhenomenonList"]).items.map((item) => item.id);
      };

      for (const token of [undefined, user, analyst]) {
        expect(await ids(token)).toContain(published.id);
        expect(await ids(token)).not.toContain(draft.id);
        const visible = token
          ? http().get(`/phenomena/${published.id}`).auth(token, { type: "bearer" })
          : http().get(`/phenomena/${published.id}`);
        expect((await visible.expect(200)).body).toMatchObject({ id: published.id, status: "published", refreshIntervalMinutes: 60 });
        const hidden = token
          ? http().get(`/phenomena/${draft.id}`).auth(token, { type: "bearer" })
          : http().get(`/phenomena/${draft.id}`);
        expect((await hidden.expect(404)).body).toMatchObject({ code: "phenomenon_not_found" });
      }

      expect(await ids(admin)).toEqual(expect.arrayContaining([draft.id, published.id]));
      expect(await ids(admin, "draft")).toContain(draft.id);
      expect(await ids(admin, "draft")).not.toContain(published.id);
    });

    it("refuses other statuses to anyone but admins", async () => {
      for (const call of [http().get("/phenomena").query({ status: "draft" }), http().get("/phenomena").query({ status: "archived" }).auth(analyst, { type: "bearer" })]) {
        expect((await call.expect(403)).body).toMatchObject({ code: "forbidden" });
      }
      await http().get("/phenomena").query({ status: "published" }).expect(200);
    });

    it("lists by name", async () => {
      await create(definition({ name: "zz last" }));
      await create(definition({ name: "AA first" }));
      const names = ((await http().get("/phenomena").auth(admin, { type: "bearer" }).expect(200)).body as Schemas["PhenomenonList"]).items.map(
        (item) => item.name.toLowerCase(),
      );
      expect(names).toEqual([...names].sort());
    });

    it("lists every phenomenon with its refresh interval", async () => {
      const created = await create(definition({ name: "Listed with its interval" }));
      await update(created, { ...definition({ name: "Listed with its interval" }), refreshIntervalMinutes: 15 }).expect(200);
      const { items } = (await http().get("/phenomena").auth(admin, { type: "bearer" }).expect(200)).body as Schemas["PhenomenonList"];
      expect(items.find((item) => item.id === created.id)).toMatchObject({ refreshIntervalMinutes: 15 });
      for (const item of items) {
        expect(item.refreshIntervalMinutes).toEqual(expect.any(Number));
      }
    });

    it("answers 404 for a phenomenon that does not exist", async () => {
      const response = await http().get("/phenomena/999999").auth(admin, { type: "bearer" }).expect(404);
      expect(response.body).toMatchObject({ code: "phenomenon_not_found" });
    });
  });

  describe("changing", () => {
    it("replaces the definition and increases the revision", async () => {
      const created = await create();
      const response = await update(created, definition({ name: "Renamed", characteristics: [...definition().characteristics, { type: "date", key: "occurred_on", label: "Date", required: false, retired: false }] })).expect(200);
      expect(response.body).toMatchObject({ name: "Renamed", revision: 2 });
      expect(Date.parse((response.body as Phenomenon).updatedAt)).toBeGreaterThanOrEqual(Date.parse(created.updatedAt));
    });

    it("saves a new refresh interval, increasing the revision", async () => {
      const created = await create();
      const response = await update(created, { ...definition(), refreshIntervalMinutes: 360 }).expect(200);
      expect(response.body).toMatchObject({ refreshIntervalMinutes: 360, revision: 2 });

      const read = await http().get(`/phenomena/${created.id}`).auth(admin, { type: "bearer" }).expect(200);
      expect(read.body).toMatchObject({ refreshIntervalMinutes: 360, revision: 2 });
    });

    it("keeps the refresh interval when a change leaves it out", async () => {
      const created = await create();
      const changed = (await update(created, { ...definition(), refreshIntervalMinutes: 360 }).expect(200)).body as Phenomenon;

      const response = await update(changed, definition({ name: "Renamed only" })).expect(200);
      expect(response.body).toMatchObject({ name: "Renamed only", refreshIntervalMinutes: 360, revision: 3 });
    });

    it("refuses a refresh interval under 5 minutes or over 30 days, changing nothing", async () => {
      const created = await create();
      for (const refreshIntervalMinutes of [4, 43201]) {
        const response = await update(created, { ...definition({ name: "Not saved" }), refreshIntervalMinutes }).expect(400);
        expect(response.body).toMatchObject({
          code: "invalid_request",
          details: { errors: [expect.objectContaining({ path: "/body/refreshIntervalMinutes" })] },
        });
      }

      const read = await http().get(`/phenomena/${created.id}`).auth(admin, { type: "bearer" }).expect(200);
      expect(read.body).toEqual(created);
    });

    it("saves a smoothing, keeps it when a change leaves it out, and stops smoothing on null", async () => {
      const created = await create();
      const indexSmoothing = { halfLifeMinutes: 1440, restValue: -2.5 };
      const smoothed = (await update(created, { ...definition(), indexSmoothing }).expect(200)).body as Phenomenon;
      expect(smoothed).toMatchObject({ indexSmoothing, refreshIntervalMinutes: 60, revision: 2 });

      const renamed = (await update(smoothed, definition({ name: "Renamed only" })).expect(200)).body as Phenomenon;
      expect(renamed).toMatchObject({ name: "Renamed only", indexSmoothing, revision: 3 });

      const stopped = await update(renamed, { ...definition(), indexSmoothing: null }).expect(200);
      expect(stopped.body).toMatchObject({ indexSmoothing: null, revision: 4 });

      const read = await http().get(`/phenomena/${created.id}`).auth(admin, { type: "bearer" }).expect(200);
      expect(read.body).toMatchObject({ indexSmoothing: null, revision: 4 });
    });

    it("refuses a half-life under 1 minute, over a year or not whole, or a smoothing without a rest value, changing nothing", async () => {
      const created = await create();
      const refused = [{ halfLifeMinutes: 0, restValue: 0 }, { halfLifeMinutes: 525601, restValue: 0 }, { halfLifeMinutes: 1.5, restValue: 0 }, { halfLifeMinutes: 60 }];
      for (const indexSmoothing of refused) {
        const response = await update(created, { ...definition({ name: "Not saved" }), indexSmoothing } as never).expect(400);
        // A wrong value can break more than one rule of the nullable schema, so only the path is checked.
        const body = response.body as { code: string; details: { errors: { path: string }[] } };
        expect(body.code).toBe("invalid_request");
        expect(body.details.errors.some((error) => error.path.startsWith("/body/indexSmoothing"))).toBe(true);
      }

      const read = await http().get(`/phenomena/${created.id}`).auth(admin, { type: "bearer" }).expect(200);
      expect(read.body).toEqual(created);
    });

    it("saves index color stops, keeps them when a change leaves them out, and clears them on a draft with null", async () => {
      const created = await create();
      expect(created.indexColorStops).toBeNull();
      const painted = (await update(created, { ...definition(), indexColorStops: [100, 50.5, -3] }).expect(200)).body as Phenomenon;
      expect(painted).toMatchObject({ indexColorStops: [100, 50.5, -3], revision: 2 });

      const renamed = (await update(painted, definition({ name: "Renamed only" })).expect(200)).body as Phenomenon;
      expect(renamed).toMatchObject({ name: "Renamed only", indexColorStops: [100, 50.5, -3], revision: 3 });

      const cleared = await update(renamed, { ...definition(), indexColorStops: null }).expect(200);
      expect(cleared.body).toMatchObject({ indexColorStops: null, revision: 4 });
    });

    it("refuses index color stops that are not strictly monotonic, or fewer than 2 or more than 7, changing nothing", async () => {
      const created = await create();
      const monotonic = await update(created, { ...definition(), indexColorStops: [0, 10, 5] }).expect(400);
      expect(monotonic.body).toMatchObject({ code: "invalid_index_color_stops", details: { path: "/indexColorStops" } });
      for (const indexColorStops of [[1], [1, 2, 3, 4, 5, 6, 7, 8]]) {
        const response = await update(created, { ...definition(), indexColorStops }).expect(400);
        expect(response.body).toMatchObject({ code: "invalid_request" });
      }

      const read = await http().get(`/phenomena/${created.id}`).auth(admin, { type: "bearer" }).expect(200);
      expect(read.body).toEqual(created);
    });

    it("refuses to clear the index color stops of a published phenomenon", async () => {
      const published = await publish(await create());
      const response = await update(published, { ...definition(), indexColorStops: null }).expect(400);
      expect(response.body).toMatchObject({ code: "phenomenon_without_index_color_stops", details: { path: "/indexColorStops" } });
    });

    describe("formal complaint", () => {
      const formalComplaint: Schemas["FormalComplaint"] = {
        message: "A report here feeds the map. It is not a complaint.\nTo complain, call or write to:",
        contacts: [
          { label: "Línea 103", phones: ["103"], emails: [] },
          { label: "Fiscalía del Estado", phones: ["+52 33 3837 6000", "33 3030 2900"], emails: ["denuncias@example.org"] },
        ],
      };
      const read = async (phenomenon: Phenomenon) =>
        (await http().get(`/phenomena/${phenomenon.id}`).auth(admin, { type: "bearer" }).expect(200)).body as Phenomenon;

      it("starts empty, is saved trimmed and shown to everyone, is kept when left out and cleared when emptied", async () => {
        const created = await create();
        expect(created.formalComplaint).toEqual({ message: "", contacts: [] });

        const padded = { message: `  ${formalComplaint.message}  `, contacts: [{ label: " Línea 103 ", phones: ["103"], emails: [] }, formalComplaint.contacts[1]!] };
        const saved = (await update(created, { ...definition(), formalComplaint: padded }).expect(200)).body as Phenomenon;
        expect(saved).toMatchObject({ formalComplaint, revision: 2 });
        const published = await publish(saved);
        const anonymous = await http().get(`/phenomena/${published.id}`).expect(200);
        expect(anonymous.body).toMatchObject({ formalComplaint });

        const kept = (await update(published, { ...definition(), name: "Renamed" }).expect(200)).body as Phenomenon;
        expect(kept).toMatchObject({ name: "Renamed", formalComplaint });

        const cleared = (await update(kept, { ...definition(), formalComplaint: { message: "", contacts: [] } }).expect(200)).body as Phenomenon;
        expect(await read(cleared)).toMatchObject({ formalComplaint: { message: "", contacts: [] } });
      });

      it("refuses a contact with no phone and no email, pointing at it", async () => {
        const created = await create();
        const body = { ...definition(), formalComplaint: { message: "", contacts: [formalComplaint.contacts[0]!, { label: "Nobody", phones: [], emails: [] }] } };
        const response = await update(created, body).expect(400);
        expect(response.body).toMatchObject({ code: "complaint_contact_without_way", details: { path: "/formalComplaint/contacts/1" } });
        expect(await read(created)).toMatchObject({ revision: 1, formalComplaint: { message: "", contacts: [] } });
      });

      it.each([
        ["a phone with letters", { label: "SIAPA", phones: ["073-ABC"], emails: [] }],
        ["a phone too short", { label: "SIAPA", phones: ["1"], emails: [] }],
        ["an email without a domain", { label: "SIAPA", phones: [], emails: ["quejas@"] }],
        ["a blank label", { label: "   ", phones: ["073"], emails: [] }],
      ])("refuses %s through the contract", async (_, contact) => {
        const created = await create();
        await update(created, { ...definition(), formalComplaint: { message: "", contacts: [contact] } }).expect(400);
      });

      it("refuses a message longer than 2000 characters and more than 10 contacts", async () => {
        const created = await create();
        await update(created, { ...definition(), formalComplaint: { message: "x".repeat(2001), contacts: [] } }).expect(400);
        const many = Array.from({ length: 11 }, (_, i) => ({ label: `Line ${i}`, phones: ["073"], emails: [] }));
        await update(created, { ...definition(), formalComplaint: { message: "", contacts: many } }).expect(400);
      });
    });

    describe("notifications", () => {
      const notifications = { threshold: 2.5, windowMinutes: 240, floorStop: 1 };
      /** A draft with three stops and notifications on, at revision 3. */
      const notified = async () => {
        const painted = await giveColorStops(app, admin, await create(), [0, 5, 10]);
        return (await update(painted, { ...definition(), notifications }).expect(200)).body as Phenomenon;
      };
      const read = async (phenomenon: Phenomenon) =>
        (await http().get(`/phenomena/${phenomenon.id}`).auth(admin, { type: "bearer" }).expect(200)).body as Phenomenon;

      it("saves them, returns them on every read, keeps them when a change leaves them out, and turns them off on null", async () => {
        const saved = await notified();
        expect(saved).toMatchObject({ notifications, revision: 3 });
        expect(await read(saved)).toMatchObject({ notifications, revision: 3 });
        const listed = (await http().get("/phenomena?status=draft").auth(admin, { type: "bearer" }).expect(200)).body as Schemas["PhenomenonList"];
        expect(listed.items.find((item) => item.id === saved.id)).toMatchObject({ notifications });

        const renamed = (await update(saved, definition({ name: "Renamed only" })).expect(200)).body as Phenomenon;
        expect(renamed).toMatchObject({ name: "Renamed only", notifications, revision: 4 });

        const withoutFloor = (await update(renamed, { ...definition(), notifications: { threshold: 0.1, windowMinutes: 60 } }).expect(200)).body as Phenomenon;
        expect(withoutFloor.notifications).toEqual({ threshold: 0.1, windowMinutes: 60 });

        const off = (await update(withoutFloor, { ...definition(), notifications: null }).expect(200)).body as Phenomenon;
        expect(off).toMatchObject({ notifications: null, revision: 6 });
        expect(await read(off)).toMatchObject({ notifications: null, revision: 6 });
      });

      it("refuses a window shorter than the refresh interval, pointing at whichever moved, changing nothing", async () => {
        const saved = await notified();
        const lowered = await update(saved, { ...definition(), notifications: { ...notifications, windowMinutes: 30 } }).expect(400);
        expect(lowered.body).toMatchObject({ code: "notification_window_too_short", details: { path: "/notifications/windowMinutes" } });
        const raised = await update(saved, { ...definition(), refreshIntervalMinutes: 360 }).expect(400);
        expect(raised.body).toMatchObject({ code: "notification_window_too_short", details: { path: "/refreshIntervalMinutes" } });
        expect(await read(saved)).toEqual(saved);
      });

      it("refuses a floor that is not a position of the color stops, pointing at whichever moved, changing nothing", async () => {
        const saved = await notified();
        const raised = await update(saved, { ...definition(), notifications: { ...notifications, floorStop: 3 } }).expect(400);
        expect(raised.body).toMatchObject({ code: "invalid_notification_floor", details: { path: "/notifications/floorStop" } });
        const reduced = await update(saved, { ...definition(), indexColorStops: [0, 10], notifications: { ...notifications, floorStop: 2 } }).expect(400);
        expect(reduced.body).toMatchObject({ code: "invalid_notification_floor", details: { path: "/notifications/floorStop" } });
        const cleared = await update(saved, { ...definition(), indexColorStops: null }).expect(400);
        expect(cleared.body).toMatchObject({ code: "invalid_notification_floor", details: { path: "/indexColorStops" } });
        const none = await update(await create(), { ...definition(), notifications }).expect(400);
        expect(none.body).toMatchObject({ code: "invalid_notification_floor", details: { path: "/notifications/floorStop" } });
        expect(await read(saved)).toEqual(saved);
      });

      it("refuses settings out of the contract's ranges, changing nothing", async () => {
        const saved = await notified();
        for (const refused of [
          { ...notifications, threshold: 0 },
          { ...notifications, windowMinutes: 4 },
          { ...notifications, windowMinutes: 10081 },
          { ...notifications, windowMinutes: 240.5 },
          { ...notifications, floorStop: 7 },
          { threshold: 1 },
        ]) {
          const response = await update(saved, { ...definition({ name: "Not saved" }), notifications: refused } as never).expect(400);
          const body = response.body as { code: string; details: { errors: { path: string }[] } };
          expect(body.code).toBe("invalid_request");
          expect(body.details.errors.some((error) => error.path.startsWith("/body/notifications"))).toBe(true);
        }
        expect(await read(saved)).toEqual(saved);
      });
    });

    it("refuses a change made against an older revision", async () => {
      const created = await create();
      await update(created, definition({ name: "First" })).expect(200);
      const response = await update(created, definition({ name: "Second" })).expect(409);
      expect(response.body).toMatchObject({ code: "phenomenon_revision_conflict" });
    });

    it("keeps every saved characteristic and its type once published", async () => {
      const published = await publish(await create());

      const removed = await update(published, definition({ characteristics: [victims, severity] })).expect(400);
      expect(removed.body).toMatchObject({ code: "characteristic_removed", details: { key: "weapon" } });

      const retyped = await update(published, definition({ characteristics: [victims, severity, { ...victims, key: "weapon" }] })).expect(400);
      expect(retyped.body).toMatchObject({ code: "characteristic_type_changed", details: { path: "/characteristics/2/type" } });

      const lessOptions = { ...severity, options: severity.options.slice(1) } as Characteristic;
      const dropped = await update(published, definition({ characteristics: [victims, lessOptions, weapon] })).expect(400);
      expect(dropped.body).toMatchObject({ code: "choice_option_removed" });

      const retired = await update(published, definition({ characteristics: [victims, severity, { ...weapon, retired: true }] })).expect(200);
      expect((retired.body as Phenomenon).characteristics[2]).toMatchObject({ key: "weapon", retired: true });
    });

    it("refuses a function that uses a retired characteristic", async () => {
      const created = await create();
      const response = await update(created, definition({ characteristics: [victims, { ...severity, retired: true }, weapon] })).expect(400);
      expect(response.body).toMatchObject({ code: "characteristic_retired", details: { path: "/weightingFunction/left/left/characteristicKey" } });
    });

    it("refuses a blank in a published function", async () => {
      const published = await publish(await create());
      const response = await update(published, definition({ weightingFunction: { kind: "blank" } })).expect(400);
      expect(response.body).toMatchObject({ code: "incomplete_weighting_function", details: { path: "/weightingFunction" } });
    });

    it("is refused to analysts and users", async () => {
      const created = await create();
      for (const token of [analyst, user]) {
        expect((await update(created, definition(), token).expect(403)).body).toMatchObject({ code: "forbidden" });
      }
    });

    it("answers 404 for a phenomenon that does not exist", async () => {
      const response = await http().put("/phenomena/999999").auth(admin, { type: "bearer" }).send({ baseRevision: 1, ...definition() }).expect(404);
      expect(response.body).toMatchObject({ code: "phenomenon_not_found" });
    });
  });

  describe("status", () => {
    const changeStatus = (phenomenon: Phenomenon, status: string, token = admin) =>
      http().put(`/phenomena/${phenomenon.id}/status`).auth(token, { type: "bearer" }).send({ baseRevision: phenomenon.revision, status });

    it("publishes, archives and republishes", async () => {
      const published = await publish(await create());
      expect(published).toMatchObject({ status: "published", revision: 3 });
      const archived = (await changeStatus(published, "archived").expect(200)).body as Phenomenon;
      expect(archived.status).toBe("archived");
      await http().get(`/phenomena/${archived.id}`).expect(404);
      expect((await changeStatus(archived, "published").expect(200)).body).toMatchObject({ status: "published", revision: 5 });
    });

    it("refuses to publish a function with a blank", async () => {
      const created = await create(definition({ weightingFunction: { kind: "operation", operator: "divide", left: { kind: "aggregate", function: "count" }, right: { kind: "blank" } } }));
      const response = await changeStatus(created, "published").expect(400);
      expect(response.body).toMatchObject({ code: "incomplete_weighting_function", details: { path: "/weightingFunction/right" } });
    });

    it("refuses to publish without index color stops", async () => {
      const created = await create();
      const response = await changeStatus(created, "published").expect(400);
      expect(response.body).toMatchObject({ code: "phenomenon_without_index_color_stops", details: { path: "/indexColorStops" } });
    });

    it("refuses a transition the life of a phenomenon does not have", async () => {
      const created = await create();
      expect((await changeStatus(created, "archived").expect(409)).body).toMatchObject({ code: "invalid_status_transition" });
      const published = await publish(created);
      expect((await changeStatus(published, "draft").expect(409)).body).toMatchObject({ code: "invalid_status_transition" });
    });

    it("refuses a change made against an older revision", async () => {
      const created = await create();
      await update(created, definition({ name: "Moved on" })).expect(200);
      expect((await changeStatus(created, "published").expect(409)).body).toMatchObject({ code: "phenomenon_revision_conflict" });
    });

    it("is refused to analysts", async () => {
      const created = await create();
      await changeStatus(created, "published", analyst).expect(403);
    });
  });

  describe("deleting", () => {
    it("deletes a draft for good", async () => {
      const created = await create();
      await http().delete(`/phenomena/${created.id}`).auth(admin, { type: "bearer" }).expect(204);
      await http().get(`/phenomena/${created.id}`).auth(admin, { type: "bearer" }).expect(404);
    });

    it("refuses to delete a phenomenon that was published", async () => {
      const published = await publish(await create());
      const response = await http().delete(`/phenomena/${published.id}`).auth(admin, { type: "bearer" }).expect(409);
      expect(response.body).toMatchObject({ code: "phenomenon_not_draft" });
    });

    it("is refused to analysts and users", async () => {
      const created = await create();
      for (const token of [analyst, user]) {
        await http().delete(`/phenomena/${created.id}`).auth(token, { type: "bearer" }).expect(403);
      }
    });
  });
});
