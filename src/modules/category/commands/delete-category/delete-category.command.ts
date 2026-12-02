import { Command } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { CategoryInUseError, CategoryNotFoundError } from "../../domain/category.errors.js";

/** Deletes a category that no phenomenon uses. */
export class DeleteCategoryCommand extends Command<Result<void, CategoryNotFoundError | CategoryInUseError>> {
  constructor(readonly id: number) {
    super();
  }
}
