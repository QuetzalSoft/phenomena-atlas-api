import { Controller, Get, Req } from "@nestjs/common";
import { QueryBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { type AuthorizedRequest, callerHas, callerOf } from "../../../account/account.public.js";
import { ListMySubscriptionsQuery } from "./list-my-subscriptions.query.js";

@Controller()
export class ListMySubscriptionsHttpController {
  constructor(private readonly queryBus: QueryBus) {}

  @Get("accounts/me/subscriptions")
  listMySubscriptions(@Req() request: AuthorizedRequest): Promise<Schemas["SubscriptionList"]> {
    return this.queryBus.execute(new ListMySubscriptionsQuery(callerOf(request).id, callerHas(request, "admin")));
  }
}
