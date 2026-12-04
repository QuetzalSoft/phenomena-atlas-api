import { Controller, Delete, HttpCode, Param, ParseIntPipe, Req } from "@nestjs/common";
import { CommandBus } from "@nestjs/cqrs";
import { type AuthorizedRequest, callerOf } from "../../../account/account.public.js";
import { subscriptionHttpError } from "../subscription-http-error.js";
import { DeleteMySubscriptionCommand } from "./delete-my-subscription.command.js";

@Controller()
export class DeleteMySubscriptionHttpController {
  constructor(private readonly commandBus: CommandBus) {}

  @Delete("accounts/me/subscriptions/:phenomenonId")
  @HttpCode(204)
  async deleteMySubscription(@Param("phenomenonId", ParseIntPipe) phenomenonId: number, @Req() request: AuthorizedRequest): Promise<void> {
    const result = await this.commandBus.execute(new DeleteMySubscriptionCommand(callerOf(request).id, phenomenonId));
    if (result.isErr()) {
      throw subscriptionHttpError(result.error);
    }
  }
}
