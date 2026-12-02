import { Controller, Get, Param, ParseIntPipe, Req } from "@nestjs/common";
import { QueryBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { ContractHttpException } from "../../../../libs/api/contract-http.exception.js";
import { type AuthorizedRequest, callerHas } from "../../../account/account.public.js";
import { GetPhenomenonIndexHistoryQuery } from "./get-phenomenon-index-history.query.js";

@Controller()
export class GetPhenomenonIndexHistoryHttpController {
  constructor(private readonly queryBus: QueryBus) {}

  @Get("phenomena/:phenomenonId/index/history")
  async getPhenomenonIndexHistory(
    @Param("phenomenonId", ParseIntPipe) id: number,
    @Req() request: AuthorizedRequest,
  ): Promise<Schemas["PhenomenonIndexHistory"]> {
    // Visible like the phenomenon: drafts and archived phenomena exist only for admins.
    const result = await this.queryBus.execute(new GetPhenomenonIndexHistoryQuery(id, { includeUnpublished: callerHas(request, "admin") }));
    if (result.isErr()) {
      throw new ContractHttpException(404, result.error.code, result.error.message);
    }
    return result.value;
  }
}
