import { Inject } from "@nestjs/common";
import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import { type Kysely, sql } from "kysely";
import type { Schemas } from "../../../../libs/api/contract.js";
import { DATABASE, type Database } from "../../../../libs/db/database.js";
import { categoryResponse } from "../../category.mapper.js";
import { ListCategoriesQuery } from "./list-categories.query.js";

@QueryHandler(ListCategoriesQuery)
export class ListCategoriesQueryHandler implements IQueryHandler<ListCategoriesQuery> {
  constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  async execute(): Promise<Schemas["CategoryList"]> {
    // Nothing about the phenomena of each category: the list is public and must not reveal drafts.
    const rows = await this.db.selectFrom("category").selectAll().orderBy(sql`lower(name)`).orderBy("id").execute();
    return { items: rows.map(categoryResponse) };
  }
}
