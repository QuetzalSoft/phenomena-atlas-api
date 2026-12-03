import type { Selectable } from "kysely";
import type { Schemas } from "../../libs/api/contract.js";
import type { CategoryTable } from "../../libs/db/database.js";
import { type CategoryDefinition, normalizeCategory } from "./domain/category.js";

export type CategoryRow = Selectable<CategoryTable>;

/** A definition from a request, rebuilt field by field and with its name normalized. */
export function categoryFromRequest(body: Schemas["CategoryDefinition"]): CategoryDefinition {
  return normalizeCategory({ name: body.name, description: body.description });
}

export function categoryResponse(row: CategoryRow): Schemas["Category"] {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}
