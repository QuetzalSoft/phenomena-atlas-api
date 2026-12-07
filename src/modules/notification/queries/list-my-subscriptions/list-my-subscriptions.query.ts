import { Query } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";

/** The caller's subscriptions to the phenomena they can see, by phenomenon name. */
export class ListMySubscriptionsQuery extends Query<Schemas["SubscriptionList"]> {
  constructor(
    readonly accountId: string,
    /** Admins see drafts and archived phenomena, and so their subscriptions to them. */
    readonly callerSeesUnpublished: boolean,
  ) {
    super();
  }
}
