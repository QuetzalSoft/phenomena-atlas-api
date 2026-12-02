import { Controller, Get, Param, ParseIntPipe, Req } from "@nestjs/common";
import { QueryBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { ContractHttpException } from "../../../../libs/api/contract-http.exception.js";
import { type AuthorizedRequest, callerHas } from "../../../account/account.public.js";
import { GetPhenomenonIndexSnapshotQuery } from "./get-phenomenon-index-snapshot.query.js";

@Controller()
export class GetPhenomenonIndexSnapshotHttpController {
  constructor(private readonly queryBus: QueryBus) {}

  @Get("phenomena/:phenomenonId/index/history/:snapshotId")
  async getPhenomenonIndexSnapshot(
    @Param("phenomenonId", ParseIntPipe) id: number,
    @Param("snapshotId", ParseIntPipe) snapshotId: number,
    @Req() request: AuthorizedRequest,
  ): Promise<Schemas["PhenomenonIndex"]> {
    // Visible like the phenomenon: drafts and archived phenomena exist only for admins.
    const result = await this.queryBus.execute(
      new GetPhenomenonIndexSnapshotQuery(id, snapshotId, { includeUnpublished: callerHas(request, "admin") }),
    );
    if (result.isErr()) {
      throw new ContractHttpException(404, result.error.code, result.error.message);
    }
    return result.value;
  }
}
