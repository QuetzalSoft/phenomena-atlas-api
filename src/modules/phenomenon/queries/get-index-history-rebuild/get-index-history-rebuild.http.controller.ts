import { Controller, Get, Param, ParseIntPipe, Req } from "@nestjs/common";
import { QueryBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { ContractHttpException } from "../../../../libs/api/contract-http.exception.js";
import { type AuthorizedRequest, callerHas } from "../../../account/account.public.js";
import { GetIndexHistoryRebuildQuery } from "./get-index-history-rebuild.query.js";

@Controller()
export class GetIndexHistoryRebuildHttpController {
  constructor(private readonly queryBus: QueryBus) {}

  // Analysts and above: the contract's minimum role is checked before this runs.
  @Get("phenomena/:phenomenonId/index/history-rebuild")
  async getIndexHistoryRebuild(
    @Param("phenomenonId", ParseIntPipe) id: number,
    @Req() request: AuthorizedRequest,
  ): Promise<Schemas["IndexHistoryRebuild"]> {
    const result = await this.queryBus.execute(new GetIndexHistoryRebuildQuery(id, { includeUnpublished: callerHas(request, "admin") }));
    if (result.isErr()) {
      throw new ContractHttpException(404, result.error.code, result.error.message);
    }
    return result.value;
  }
}
