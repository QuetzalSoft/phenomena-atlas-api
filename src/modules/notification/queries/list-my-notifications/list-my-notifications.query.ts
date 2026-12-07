import { Query } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { Schemas } from "../../../../libs/api/contract.js";
import type { InvalidCursorError } from "../notification-cursor.js";

/** A page of the notifications mailed to one account. */
export class ListMyNotificationsQuery extends Query<Result<Schemas["NotificationPage"], InvalidCursorError>> {
  constructor(
    readonly accountId: string,
    readonly limit: number,
    readonly cursor?: string,
    readonly phenomenonId?: number,
  ) {
    super();
  }
}
