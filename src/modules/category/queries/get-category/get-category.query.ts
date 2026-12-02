import { Query } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";

/** One category. Resolves to undefined when there is none. */
export class GetCategoryQuery extends Query<Schemas["Category"] | undefined> {
  constructor(readonly id: number) {
    super();
  }
}
