import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import { CATEGORY_REPOSITORY } from "../../category.di-tokens.js";
import type { CategoryRepositoryPort } from "../../database/category.repository.port.js";
import type { CategoryNameTakenError } from "../../domain/category.errors.js";
import { CreateCategoryCommand } from "./create-category.command.js";

@CommandHandler(CreateCategoryCommand)
export class CreateCategoryService implements ICommandHandler<CreateCategoryCommand> {
  constructor(@Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepositoryPort) {}

  execute({ definition }: CreateCategoryCommand): Promise<Result<number, CategoryNameTakenError>> {
    return this.categories.insert(definition);
  }
}
