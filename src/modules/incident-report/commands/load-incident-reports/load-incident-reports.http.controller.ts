import { Body, Controller, HttpCode, Param, ParseIntPipe, Post, Req } from "@nestjs/common";
import { CommandBus } from "@nestjs/cqrs";
import type { Schemas } from "../../../../libs/api/contract.js";
import { ContractHttpException } from "../../../../libs/api/contract-http.exception.js";
import { type AuthorizedRequest, callerOf } from "../../../account/account.public.js";
import { PhenomenonNotFoundError } from "../../../phenomenon/phenomenon.public.js";
import {
  FileTooLargeError,
  InvalidCsvFileError,
  InvalidIncidentReportLoadError,
  TooManyRowsError,
} from "../../domain/incident-report-load.errors.js";
import { LoadIncidentReportsCommand, type LoadIncidentReportsError } from "./load-incident-reports.command.js";

@Controller()
export class LoadIncidentReportsHttpController {
  constructor(private readonly commandBus: CommandBus) {}

  @Post("phenomena/:phenomenonId/incident-report-loads")
  @HttpCode(201)
  async loadIncidentReports(
    @Param("phenomenonId", ParseIntPipe) phenomenonId: number,
    // A text/csv body is parsed to a string. Anything else, such as an empty body, is no file.
    @Body() body: unknown,
    @Req() request: AuthorizedRequest,
  ): Promise<Schemas["IncidentReportLoad"]> {
    const file = typeof body === "string" ? body : "";
    const result = await this.commandBus.execute(new LoadIncidentReportsCommand(phenomenonId, callerOf(request).id, file));
    if (result.isErr()) {
      throw loadHttpError(result.error);
    }
    const load = result.value;
    return { id: load.id, phenomenonId: load.phenomenonId, reportCount: load.reportCount, createdAt: load.createdAt.toISOString() };
  }
}

function loadHttpError(error: LoadIncidentReportsError): ContractHttpException {
  if (error instanceof PhenomenonNotFoundError) {
    return new ContractHttpException(404, error.code, error.message);
  }
  if (error instanceof InvalidIncidentReportLoadError) {
    return new ContractHttpException(400, error.code, error.message, { problems: error.problems, truncated: error.truncated });
  }
  if (error instanceof InvalidCsvFileError) {
    return new ContractHttpException(400, error.code, error.message, error.row === undefined ? undefined : { row: error.row });
  }
  if (error instanceof FileTooLargeError || error instanceof TooManyRowsError) {
    return new ContractHttpException(400, error.code, error.message);
  }
  // A duplicate file, or a phenomenon that does not accept reports.
  return new ContractHttpException(409, error.code, error.message);
}
