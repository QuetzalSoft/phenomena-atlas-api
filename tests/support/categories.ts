import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import type { Schemas } from "../../src/libs/api/contract.js";

/**
 * Creates a category as `admin` and returns it. Specs share the database, and category names
 * are unique, so each spec passes a name of its own.
 */
export async function createCategory(app: NestExpressApplication, admin: string, name: string): Promise<Schemas["Category"]> {
  const response = await request(app.getHttpServer())
    .post("/categories")
    .auth(admin, { type: "bearer" })
    .send({ name, description: "" })
    .expect(201);
  return response.body as Schemas["Category"];
}
