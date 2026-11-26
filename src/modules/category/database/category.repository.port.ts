import type { Result } from "neverthrow";
import type { CategoryDefinition } from "../domain/category.js";
import type { CategoryInUseError, CategoryNameTakenError, CategoryNotFoundError } from "../domain/category.errors.js";

export interface CategoryRepositoryPort {
  /** Stores a new category and returns its id, unless another one has the same name. */
  insert(definition: CategoryDefinition): Promise<Result<number, CategoryNameTakenError>>;

  /** Replaces a category's name and description. */
  update(id: number, definition: CategoryDefinition): Promise<Result<void, CategoryNotFoundError | CategoryNameTakenError>>;

  /** Deletes a category that no phenomenon uses. */
  delete(id: number): Promise<Result<void, CategoryNotFoundError | CategoryInUseError>>;
}
