import { Controller, Delete, HttpCode, Param, ParseIntPipe } from "@nestjs/common";
import { CommandBus } from "@nestjs/cqrs";
import { categoryHttpError } from "../category-http-error.js";
import { DeleteCategoryCommand } from "./delete-category.command.js";

@Controller()
export class DeleteCategoryHttpController {
  constructor(private readonly commandBus: CommandBus) {}

  @Delete("categories/:categoryId")
  @HttpCode(204)
  async deleteCategory(@Param("categoryId", ParseIntPipe) id: number): Promise<void> {
    const result = await this.commandBus.execute(new DeleteCategoryCommand(id));
    if (result.isErr()) {
      throw categoryHttpError(result.error);
    }
  }
}
