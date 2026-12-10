import { Controller, Get, Param, ParseIntPipe, Res } from "@nestjs/common";
import type { Response } from "express";
import { QueryBus } from "@nestjs/cqrs";
import { ContractHttpException } from "../../../../libs/api/contract-http.exception.js";
import { GetIncidentReportLoadTemplateQuery } from "./get-incident-report-load-template.query.js";

@Controller()
export class GetIncidentReportLoadTemplateHttpController {
  constructor(private readonly queryBus: QueryBus) {}

  @Get("phenomena/:phenomenonId/incident-report-loads/template")
  async getTemplate(
    @Param("phenomenonId", ParseIntPipe) phenomenonId: number,
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    const result = await this.queryBus.execute(new GetIncidentReportLoadTemplateQuery(phenomenonId));
    return result.match(
      (template) => {
        // Only the template is CSV: a refusal is the contract's JSON Error.
        response.type("text/csv; charset=utf-8");
        return template;
      },
      (error) => {
        throw new ContractHttpException(404, error.code, error.message);
      },
    );
  }
}
