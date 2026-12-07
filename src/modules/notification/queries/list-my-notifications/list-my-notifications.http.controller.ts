import { Controller, Get, Query, Req } from "@nestjs/common";
import { QueryBus } from "@nestjs/cqrs";
import type { operations, Schemas } from "../../../../libs/api/contract.js";
import { ContractHttpException } from "../../../../libs/api/contract-http.exception.js";
import { type AuthorizedRequest, callerOf } from "../../../account/account.public.js";
import { ListMyNotificationsQuery } from "./list-my-notifications.query.js";

type Params = NonNullable<operations["Notifications_listMyNotifications"]["parameters"]["query"]>;

const defaultLimit = 50;

@Controller()
export class ListMyNotificationsHttpController {
  constructor(private readonly queryBus: QueryBus) {}

  @Get("accounts/me/notifications")
  async listMyNotifications(@Query() params: Params, @Req() request: AuthorizedRequest): Promise<Schemas["NotificationPage"]> {
    // The validator has checked the values, but query values may still arrive as strings.
    const limit = params.limit === undefined ? defaultLimit : Number(params.limit);
    const phenomenonId = params.phenomenonId === undefined ? undefined : Number(params.phenomenonId);
    const result = await this.queryBus.execute(new ListMyNotificationsQuery(callerOf(request).id, limit, params.cursor, phenomenonId));
    return result.match(
      (page) => page,
      (error) => {
        throw new ContractHttpException(400, error.code, error.message);
      },
    );
  }
}
