import { Body, Controller, Param, ParseIntPipe, Put, Req } from "@nestjs/common";
import { CommandBus, QueryBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { type AuthorizedRequest, callerHas, callerOf } from "../../../account/account.public.js";
import { GetMySubscriptionQuery } from "../../queries/get-my-subscription/get-my-subscription.query.js";
import { subscriptionHttpError } from "../subscription-http-error.js";
import { PutMySubscriptionCommand } from "./put-my-subscription.command.js";

@Controller()
export class PutMySubscriptionHttpController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Put("accounts/me/subscriptions/:phenomenonId")
  async putMySubscription(
    @Param("phenomenonId", ParseIntPipe) phenomenonId: number,
    @Body() body: Schemas["SubscriptionChange"],
    @Req() request: AuthorizedRequest,
  ): Promise<Schemas["Subscription"]> {
    const account = callerOf(request);
    // Rebuilt, so that nothing but ids is stored. The validator checked the shape.
    const regions = body.regions === "all" ? "all" : body.regions.map(Number);
    const result = await this.commandBus.execute(
      new PutMySubscriptionCommand(account.id, phenomenonId, regions, request.principal?.emailVerified === true, callerHas(request, "admin")),
    );
    if (result.isErr()) {
      throw subscriptionHttpError(result.error);
    }
    const subscription = await this.queryBus.execute(new GetMySubscriptionQuery(account.id, phenomenonId));
    if (!subscription) {
      throw new Error(`The subscription of ${account.id} to phenomenon ${phenomenonId} was saved but cannot be read back.`);
    }
    return subscription;
  }
}
