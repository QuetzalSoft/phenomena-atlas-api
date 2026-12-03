import { Body, Controller, Put, Req } from "@nestjs/common";
import { CommandBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { accountResponse } from "../../account.mapper.js";
import { type AuthorizedRequest, callerOf } from "../../authorization/authorization.guard.js";
import { profileHttpError } from "../profile-http-errors.js";
import { UpdateMyLocaleCommand } from "./update-my-locale.command.js";

@Controller()
export class UpdateMyLocaleHttpController {
  constructor(private readonly commandBus: CommandBus) {}

  @Put("accounts/me/locale")
  async updateMyLocale(
    @Body() body: Schemas["AccountLocale"],
    @Req() request: AuthorizedRequest,
  ): Promise<Schemas["Account"]> {
    const result = await this.commandBus.execute(new UpdateMyLocaleCommand(callerOf(request), body.locale));
    return result.match(
      (account) => accountResponse(account.toProps()),
      (error) => {
        throw profileHttpError(error);
      },
    );
  }
}
