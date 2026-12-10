import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Schemas } from "../src/libs/api/contract.js";
import { signInAs } from "./support/accounts.js";
import { startTestApp } from "./support/app.js";
import { createDatabase as connect } from "../src/libs/db/database.js";
import { createIsolatedDatabase } from "./support/database.js";
import { giveColorStops } from "./support/phenomena.js";

// A database of its own: category names are unique, and every test here lists them all.

type Category = Schemas["Category"];
type Phenomenon = Schemas["Phenomenon"];

const phenomenonDefinition = (categoryId?: number): Schemas["PhenomenonDefinition"] => ({
  name: "Gender violence",
  description: "",
  characteristics: [],
  weightingFunction: { kind: "aggregate", function: "count" },
  ...(categoryId !== undefined && { categoryId }),
});

describe("categories", () => {
  let app: NestExpressApplication;
  let databaseUrl: string;
  let admin: string;
  let user: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    databaseUrl = await createIsolatedDatabase("categories");
    app = await startTestApp({ DATABASE_URL: databaseUrl });
    [admin, user] = [await signInAs("grace", "admin", databaseUrl), await signInAs("judy", "user", databaseUrl)];
  });

  afterAll(async () => {
    await app.close();
  });

  const create = (name: string, description = "") =>
    http().post("/categories").auth(admin, { type: "bearer" }).send({ name, description });
  const created = async (name: string): Promise<Category> => (await create(name).expect(201)).body as Category;

  // Found by the contract fuzzing (tests/contract-fuzz): both used to answer outside the contract.
  describe("a malformed request", () => {
    it("without a body is a bad request; with a body of another type, an unsupported one", async () => {
      expect((await http().post("/categories").auth(admin, { type: "bearer" }).expect(400)).body).toEqual({
        code: "invalid_request",
        message: "The request needs a body.",
      });
      await http().post("/categories").auth(admin, { type: "bearer" }).set("Content-Type", "text/plain").send("Water").expect(415);
    });

    it("with the NUL character in its text is refused, not failed in the database", async () => {
      const response = await create("Water", "Clean\u0000water").expect(400);
      expect(response.body).toMatchObject({ code: "invalid_request" });
      await create("Wat\u0000er").expect(400);
      await http().get("/categories?x=%00").expect((answer) => expect(answer.status).toBeLessThan(500));
    });
  });

  // With color stops, so that only the category decides whether it can be published.
  const createPhenomenon = async (categoryId?: number): Promise<Phenomenon> =>
    giveColorStops(
      app,
      admin,
      (await http().post("/phenomena").auth(admin, { type: "bearer" }).send(phenomenonDefinition(categoryId)).expect(201)).body as Phenomenon,
    );
  const updatePhenomenon = (phenomenon: Phenomenon, change: Record<string, unknown>) =>
    http()
      .put(`/phenomena/${phenomenon.id}`)
      .auth(admin, { type: "bearer" })
      .send({ baseRevision: phenomenon.revision, ...phenomenonDefinition(), ...change });
  const publish = (phenomenon: Phenomenon) =>
    http().put(`/phenomena/${phenomenon.id}/status`).auth(admin, { type: "bearer" }).send({ baseRevision: phenomenon.revision, status: "published" });

  describe("creating", () => {
    it("saves the name trimmed, with repeated spaces reduced to one", async () => {
      const category = await created("  Agua   potable ");
      expect(category).toMatchObject({ name: "Agua potable", description: "" });
      expect(category.id).toBeGreaterThan(0);
    });

    it("refuses a name another category has, ignoring case, accents and spaces, and names that one", async () => {
      const violence = await created("Violencia");
      const response = await create("violéncia ").expect(409);
      expect(response.body).toMatchObject({ code: "category_name_taken", details: { categoryId: violence.id } });
    });

    it("refuses a blank name", async () => {
      await create("   ").expect(400);
    });

    it("is for admins only", async () => {
      await http().post("/categories").auth(user, { type: "bearer" }).send({ name: "Salud", description: "" }).expect(403);
      await http().post("/categories").send({ name: "Salud", description: "" }).expect(401);
    });
  });

  describe("listing", () => {
    it("shows every category by name to anyone, signed in or not", async () => {
      await created("zz Último");
      await created("aa Primero");
      const anonymous = (await http().get("/categories").expect(200)).body as Schemas["CategoryList"];
      const names = anonymous.items.map((category) => category.name);
      expect(names.indexOf("aa Primero")).toBeLessThan(names.indexOf("zz Último"));
      expect((await http().get("/categories").auth(user, { type: "bearer" }).expect(200)).body).toEqual(anonymous);
    });
  });

  describe("changing", () => {
    it("renames a category and every phenomenon in it shows the change", async () => {
      const category = await created("Contaminacion");
      const phenomenon = await createPhenomenon(category.id);

      const renamed = await http()
        .put(`/categories/${category.id}`)
        .auth(admin, { type: "bearer" })
        .send({ name: "Contaminación", description: "Agua y aire." })
        .expect(200);
      expect(renamed.body).toMatchObject({ id: category.id, name: "Contaminación", description: "Agua y aire." });

      const read = (await http().get(`/phenomena/${phenomenon.id}`).auth(admin, { type: "bearer" }).expect(200)).body as Phenomenon;
      expect(read.categoryId).toBe(category.id);
      const list = (await http().get("/categories").expect(200)).body as Schemas["CategoryList"];
      expect(list.items.find((item) => item.id === read.categoryId)?.name).toBe("Contaminación");
    });

    it("refuses a name another category has, but not its own in another spelling", async () => {
      const taken = await created("Movilidad");
      const category = await created("Seguridad");
      const response = await http().put(`/categories/${category.id}`).auth(admin, { type: "bearer" }).send({ name: "MOVILIDAD", description: "" }).expect(409);
      expect(response.body).toMatchObject({ code: "category_name_taken", details: { categoryId: taken.id } });
      await http().put(`/categories/${category.id}`).auth(admin, { type: "bearer" }).send({ name: "SEGURIDAD", description: "" }).expect(200);
    });

    it("answers 404 for an unknown category", async () => {
      const response = await http().put("/categories/999999").auth(admin, { type: "bearer" }).send({ name: "Nada", description: "" }).expect(404);
      expect(response.body).toMatchObject({ code: "category_not_found" });
    });
  });

  describe("deleting", () => {
    it("deletes a category no phenomenon uses", async () => {
      const category = await created("Temporal");
      await http().delete(`/categories/${category.id}`).auth(admin, { type: "bearer" }).expect(204);
      await http().delete(`/categories/${category.id}`).auth(admin, { type: "bearer" }).expect(404);
    });

    it("refuses while a phenomenon uses it, even a draft", async () => {
      const category = await created("En uso");
      await createPhenomenon(category.id);
      const response = await http().delete(`/categories/${category.id}`).auth(admin, { type: "bearer" }).expect(409);
      expect(response.body).toMatchObject({ code: "category_in_use" });
    });

    it("is for admins only", async () => {
      const category = await created("Protegida");
      await http().delete(`/categories/${category.id}`).auth(user, { type: "bearer" }).expect(403);
    });
  });

  describe("on a phenomenon", () => {
    it("is optional on a draft, and absent from it when there is none", async () => {
      const phenomenon = await createPhenomenon();
      expect(phenomenon).not.toHaveProperty("categoryId");
    });

    it("refuses an id that is not a category", async () => {
      const response = await http().post("/phenomena").auth(admin, { type: "bearer" }).send(phenomenonDefinition(999999)).expect(400);
      expect(response.body).toMatchObject({ code: "unknown_category", details: { path: "/categoryId" } });
    });

    it("blocks publishing without a category, and allows it with one", async () => {
      const phenomenon = await createPhenomenon();
      const refused = await publish(phenomenon).expect(400);
      expect(refused.body).toMatchObject({ code: "phenomenon_without_category" });

      const category = await created("Publicable");
      const assigned = (await updatePhenomenon(phenomenon, { categoryId: category.id }).expect(200)).body as Phenomenon;
      expect(assigned.categoryId).toBe(category.id);
      expect((await publish(assigned).expect(200)).body).toMatchObject({ status: "published", categoryId: category.id });
    });

    it("keeps the category when an update leaves it out, and clears it on a draft with null", async () => {
      const category = await created("Conservada");
      const phenomenon = await createPhenomenon(category.id);

      const kept = (await updatePhenomenon(phenomenon, { name: "Renamed" }).expect(200)).body as Phenomenon;
      expect(kept.categoryId).toBe(category.id);

      const cleared = (await updatePhenomenon(kept, { categoryId: null }).expect(200)).body as Phenomenon;
      expect(cleared).not.toHaveProperty("categoryId");
    });

    it("cannot be cleared from a published phenomenon", async () => {
      const category = await created("Fija");
      const published = (await publish(await createPhenomenon(category.id)).expect(200)).body as Phenomenon;
      const response = await updatePhenomenon(published, { categoryId: null }).expect(400);
      expect(response.body).toMatchObject({ code: "phenomenon_without_category", details: { path: "/categoryId" } });
    });

    it("must be given before a phenomenon published without one is saved again", async () => {
      // As a phenomenon published before categories existed is left by the migration.
      const category = await created("Heredada");
      const published = (await publish(await createPhenomenon(category.id)).expect(200)).body as Phenomenon;
      const db = connect(databaseUrl);
      try {
        await db.updateTable("phenomenon").set({ category_id: null }).where("id", "=", published.id).execute();
      } finally {
        await db.destroy();
      }

      const refused = await updatePhenomenon(published, { name: "Renamed" }).expect(400);
      expect(refused.body).toMatchObject({ code: "phenomenon_without_category" });
      await updatePhenomenon(published, { name: "Renamed", categoryId: category.id }).expect(200);
    });
  });
});
