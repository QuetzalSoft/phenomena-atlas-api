import { Command } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { CategoryDefinition } from "../../domain/category.js";
import type { CategoryNameTakenError, CategoryNotFoundError } from "../../domain/category.errors.js";

/** Renames a category or changes its description. */
export class UpdateCategoryCommand extends Command<Result<void, CategoryNotFoundError | CategoryNameTakenError>> {
  constructor(
    readonly id: number,
    readonly definition: CategoryDefinition,
  ) {
    super();
  }
}
