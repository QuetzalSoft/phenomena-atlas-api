import { Body, Controller, Param, ParseIntPipe, Put } from "@nestjs/common";
import { CommandBus, QueryBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { categoryFromRequest } from "../../category.mapper.js";
import { categoryHttpError } from "../category-http-error.js";
import { readBack } from "../create-category/create-category.http.controller.js";
import { UpdateCategoryCommand } from "./update-category.command.js";

@Controller()
export class UpdateCategoryHttpController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Put("categories/:categoryId")
  async updateCategory(
    @Param("categoryId", ParseIntPipe) id: number,
    @Body() body: Schemas["CategoryDefinition"],
  ): Promise<Schemas["Category"]> {
    const result = await this.commandBus.execute(new UpdateCategoryCommand(id, categoryFromRequest(body)));
    if (result.isErr()) {
      throw categoryHttpError(result.error);
    }
    return readBack(this.queryBus, id);
  }
}
