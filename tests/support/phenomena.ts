import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import type { Schemas } from "../../src/libs/api/contract.js";

type Phenomenon = Schemas["Phenomenon"];

/**
 * Gives a phenomenon index color stops as `admin`, keeping the rest of its definition, and
 * returns it at its new revision. A new phenomenon has none, and publishing needs them.
 */
export async function giveColorStops(
  app: NestExpressApplication,
  admin: string,
  phenomenon: Phenomenon,
  indexColorStops: number[] = [0, 10],
): Promise<Phenomenon> {
  const { name, description, characteristics, weightingFunction } = phenomenon;
  const response = await request(app.getHttpServer())
    .put(`/phenomena/${phenomenon.id}`)
    .auth(admin, { type: "bearer" })
    .send({ baseRevision: phenomenon.revision, name, description, characteristics, weightingFunction, indexColorStops })
    .expect(200);
  return response.body as Phenomenon;
}
