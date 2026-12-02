import { Query } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";

/** Every category, by name. */
export class ListCategoriesQuery extends Query<Schemas["CategoryList"]> {}
