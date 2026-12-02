import { Command } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { CategoryDefinition } from "../../domain/category.js";
import type { CategoryNameTakenError } from "../../domain/category.errors.js";

/** Creates a category. Resolves to its id. */
export class CreateCategoryCommand extends Command<Result<number, CategoryNameTakenError>> {
  constructor(readonly definition: CategoryDefinition) {
    super();
  }
}
