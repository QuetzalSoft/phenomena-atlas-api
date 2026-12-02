import { Inject } from "@nestjs/common";
import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import type { Kysely } from "kysely";
import type { Schemas } from "../../../../libs/api/contract.js";
import { DATABASE, type Database } from "../../../../libs/db/database.js";
import { categoryResponse } from "../../category.mapper.js";
import { GetCategoryQuery } from "./get-category.query.js";

@QueryHandler(GetCategoryQuery)
export class GetCategoryQueryHandler implements IQueryHandler<GetCategoryQuery> {
  constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  async execute({ id }: GetCategoryQuery): Promise<Schemas["Category"] | undefined> {
    const row = await this.db.selectFrom("category").selectAll().where("id", "=", id).executeTakeFirst();
    return row && categoryResponse(row);
  }
}
