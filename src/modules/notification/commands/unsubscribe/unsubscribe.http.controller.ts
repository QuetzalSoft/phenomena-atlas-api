import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { CommandBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { subscriptionHttpError } from "../subscription-http-error.js";
import { UnsubscribeCommand } from "./unsubscribe.command.js";

@Controller()
export class UnsubscribeHttpController {
  constructor(private readonly commandBus: CommandBus) {}

  /**
   * Public. The token is the authorization: a bearer token, if one comes with the request, is
   * never read, so a person signed in as anyone unsubscribes the same way.
   */
  @Post("subscriptions/unsubscribe")
  @HttpCode(204)
  async unsubscribe(@Body() body: Schemas["Unsubscription"]): Promise<void> {
    const result = await this.commandBus.execute(new UnsubscribeCommand(body.token));
    if (result.isErr()) {
      throw subscriptionHttpError(result.error);
    }
  }
}
