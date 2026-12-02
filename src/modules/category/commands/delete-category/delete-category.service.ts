import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import { CATEGORY_REPOSITORY } from "../../category.di-tokens.js";
import type { CategoryRepositoryPort } from "../../database/category.repository.port.js";
import type { CategoryInUseError, CategoryNotFoundError } from "../../domain/category.errors.js";
import { DeleteCategoryCommand } from "./delete-category.command.js";

@CommandHandler(DeleteCategoryCommand)
export class DeleteCategoryService implements ICommandHandler<DeleteCategoryCommand> {
  constructor(@Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepositoryPort) {}

  execute({ id }: DeleteCategoryCommand): Promise<Result<void, CategoryNotFoundError | CategoryInUseError>> {
    return this.categories.delete(id);
  }
}
