export class CategoryNameTakenError extends Error {
  readonly code = "category_name_taken";

  /** @param categoryId the category that already has the name */
  constructor(readonly categoryId: number) {
    super("Another category already has that name, ignoring case, accents and repeated spaces.");
  }
}

export class CategoryNotFoundError extends Error {
  readonly code = "category_not_found";

  constructor() {
    super("There is no category with that id.");
  }
}

export class CategoryInUseError extends Error {
  readonly code = "category_in_use";

  constructor() {
    super("A phenomenon belongs to this category. Move every phenomenon out of it before deleting it.");
  }
}
