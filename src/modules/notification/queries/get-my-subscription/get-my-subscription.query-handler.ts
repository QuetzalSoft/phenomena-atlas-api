import { Inject } from "@nestjs/common";
import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import type { Kysely } from "kysely";
import type { Schemas } from "../../../../libs/api/contract.js";
import { DATABASE, type Database } from "../../../../libs/db/database.js";
import { readSubscriptions } from "../subscription.read.js";
import { GetMySubscriptionQuery } from "./get-my-subscription.query.js";

@QueryHandler(GetMySubscriptionQuery)
export class GetMySubscriptionQueryHandler implements IQueryHandler<GetMySubscriptionQuery> {
  constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  async execute({ accountId, phenomenonId }: GetMySubscriptionQuery): Promise<Schemas["Subscription"] | undefined> {
    // Whatever the phenomenon's status: the caller just followed it, so it was published.
    const [subscription] = await readSubscriptions(this.db, { accountId, phenomenonId, includeUnpublished: true });
    return subscription;
  }
}
