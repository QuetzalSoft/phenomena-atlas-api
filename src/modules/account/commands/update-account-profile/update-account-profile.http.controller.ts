import { Body, Controller, Param, Put, Req } from "@nestjs/common";
import { CommandBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { accountResponse } from "../../account.mapper.js";
import { type AuthorizedRequest, callerOf } from "../../authorization/authorization.guard.js";
import { profileEditOf } from "../profile-edit-of.js";
import { profileHttpError } from "../profile-http-errors.js";
import { UpdateAccountProfileCommand } from "./update-account-profile.command.js";

@Controller()
export class UpdateAccountProfileHttpController {
  constructor(private readonly commandBus: CommandBus) {}

  @Put("accounts/:accountId/profile")
  async updateAccountProfile(
    @Param("accountId") accountId: string,
    @Body() body: Schemas["AccountProfile"],
    @Req() request: AuthorizedRequest,
  ): Promise<Schemas["Account"]> {
    const result = await this.commandBus.execute(new UpdateAccountProfileCommand(accountId, profileEditOf(body), callerOf(request)));
    return result.match(
      (account) => accountResponse(account.toProps()),
      (error) => {
        throw profileHttpError(error);
      },
    );
  }
}
