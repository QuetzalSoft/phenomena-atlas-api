import { Query } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";

/**
 * One account's subscription to one phenomenon as the contract returns it, or undefined. Not
 * an operation of its own: putMySubscription reads back what it wrote with it.
 */
export class GetMySubscriptionQuery extends Query<Schemas["Subscription"] | undefined> {
  constructor(
    readonly accountId: string,
    readonly phenomenonId: number,
  ) {
    super();
  }
}
