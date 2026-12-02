import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import { CATEGORY_REPOSITORY } from "../../category.di-tokens.js";
import type { CategoryRepositoryPort } from "../../database/category.repository.port.js";
import type { CategoryNameTakenError, CategoryNotFoundError } from "../../domain/category.errors.js";
import { UpdateCategoryCommand } from "./update-category.command.js";

@CommandHandler(UpdateCategoryCommand)
export class UpdateCategoryService implements ICommandHandler<UpdateCategoryCommand> {
  constructor(@Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepositoryPort) {}

  execute({ id, definition }: UpdateCategoryCommand): Promise<Result<void, CategoryNotFoundError | CategoryNameTakenError>> {
    return this.categories.update(id, definition);
  }
}
