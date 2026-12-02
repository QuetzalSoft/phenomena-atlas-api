import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { CommandBus, QueryBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { categoryFromRequest } from "../../category.mapper.js";
import { GetCategoryQuery } from "../../queries/get-category/get-category.query.js";
import { categoryHttpError } from "../category-http-error.js";
import { CreateCategoryCommand } from "./create-category.command.js";

@Controller()
export class CreateCategoryHttpController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Post("categories")
  @HttpCode(201)
  async createCategory(@Body() body: Schemas["CategoryDefinition"]): Promise<Schemas["Category"]> {
    const result = await this.commandBus.execute(new CreateCategoryCommand(categoryFromRequest(body)));
    if (result.isErr()) {
      throw categoryHttpError(result.error);
    }
    return readBack(this.queryBus, result.value);
  }
}

/** The category a command just wrote, as the contract returns it. */
export async function readBack(queryBus: QueryBus, id: number): Promise<Schemas["Category"]> {
  const category = await queryBus.execute(new GetCategoryQuery(id));
  if (!category) {
    throw new Error(`Category ${id} was written but cannot be read back.`);
  }
  return category;
}
