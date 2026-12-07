import { Body, Controller, Param, ParseIntPipe, Put } from "@nestjs/common";
import { CommandBus, QueryBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { definitionFromRequest, formalComplaintFromRequest, notificationsFromRequest } from "../../phenomenon.mapper.js";
import { readBack } from "../create-phenomenon/create-phenomenon.http.controller.js";
import { phenomenonHttpError } from "../phenomenon-http-error.js";
import { UpdatePhenomenonCommand } from "./update-phenomenon.command.js";

@Controller()
export class UpdatePhenomenonHttpController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Put("phenomena/:phenomenonId")
  async updatePhenomenon(
    @Param("phenomenonId", ParseIntPipe) id: number,
    @Body() body: Schemas["PhenomenonChange"],
  ): Promise<Schemas["Phenomenon"]> {
    // Their shapes were checked against the contract. Omitted, each is undefined and the
    // current one is kept.
    const result = await this.commandBus.execute(
      new UpdatePhenomenonCommand(
        id,
        body.baseRevision,
        definitionFromRequest(body),
        {
          refreshIntervalMinutes: body.refreshIntervalMinutes,
          indexSmoothing: body.indexSmoothing && { halfLifeMinutes: body.indexSmoothing.halfLifeMinutes, restValue: body.indexSmoothing.restValue },
          indexColorStops: body.indexColorStops,
          notifications: notificationsFromRequest(body.notifications),
        },
        body.categoryId,
        formalComplaintFromRequest(body.formalComplaint),
      ),
    );
    if (result.isErr()) {
      throw phenomenonHttpError(result.error);
    }
    return readBack(this.queryBus, id);
  }
}
