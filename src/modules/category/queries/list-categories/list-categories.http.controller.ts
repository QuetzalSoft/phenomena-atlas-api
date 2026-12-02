import { Controller, Get } from "@nestjs/common";
import { QueryBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { ListCategoriesQuery } from "./list-categories.query.js";

@Controller()
export class ListCategoriesHttpController {
  constructor(private readonly queryBus: QueryBus) {}

  @Get("categories")
  listCategories(): Promise<Schemas["CategoryList"]> {
    return this.queryBus.execute(new ListCategoriesQuery());
  }
}
