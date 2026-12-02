/** What an admin defines about a category. */
export interface CategoryDefinition {
  name: string;
  description: string;
}

/**
 * A category's name as it is saved: without leading or trailing whitespace, and with every
 * run of whitespace inside it reduced to one space. ADR 0020 in the system repository.
 */
export function normalizeCategoryName(name: string): string {
  return name.trim().replace(/\s+/gu, " ");
}

/**
 * A category's name as names are compared: normalized, lowercase and without accents, so
 * that "Violencia" and " violéncia " are the same name. Two categories never share one.
 */
export function categoryNameKey(name: string): string {
  return normalizeCategoryName(name).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().normalize("NFC");
}

/** The definition as it is saved, with its name normalized. */
export function normalizeCategory(definition: CategoryDefinition): CategoryDefinition {
  return { name: normalizeCategoryName(definition.name), description: definition.description };
}
