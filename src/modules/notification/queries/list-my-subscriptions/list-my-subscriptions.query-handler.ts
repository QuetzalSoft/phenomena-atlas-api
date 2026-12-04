import { Inject } from "@nestjs/common";
import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import type { Kysely } from "kysely";
import type { Schemas } from "../../../../libs/api/contract.js";
import { DATABASE, type Database } from "../../../../libs/db/database.js";
import { readSubscriptions } from "../subscription.read.js";
import { ListMySubscriptionsQuery } from "./list-my-subscriptions.query.js";

@QueryHandler(ListMySubscriptionsQuery)
export class ListMySubscriptionsQueryHandler implements IQueryHandler<ListMySubscriptionsQuery> {
  constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  async execute({ accountId, callerSeesUnpublished }: ListMySubscriptionsQuery): Promise<Schemas["SubscriptionList"]> {
    return { items: await readSubscriptions(this.db, { accountId, includeUnpublished: callerSeesUnpublished }) };
  }
}
