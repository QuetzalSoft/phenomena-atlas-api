import { Controller, Get, Header, Param, ParseIntPipe } from "@nestjs/common";
import { QueryBus } from "@nestjs/cqrs";
import { ContractHttpException } from "../../../../libs/api/contract-http.exception.js";
import { GetIncidentReportLoadTemplateQuery } from "./get-incident-report-load-template.query.js";

@Controller()
export class GetIncidentReportLoadTemplateHttpController {
  constructor(private readonly queryBus: QueryBus) {}

  @Get("phenomena/:phenomenonId/incident-report-loads/template")
  @Header("Content-Type", "text/csv; charset=utf-8")
  async getTemplate(@Param("phenomenonId", ParseIntPipe) phenomenonId: number): Promise<string> {
    const result = await this.queryBus.execute(new GetIncidentReportLoadTemplateQuery(phenomenonId));
    return result.match(
      (template) => template,
      (error) => {
        throw new ContractHttpException(404, error.code, error.message);
      },
    );
  }
}
