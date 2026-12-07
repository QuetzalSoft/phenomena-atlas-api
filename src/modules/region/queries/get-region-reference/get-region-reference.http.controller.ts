import { Controller, Get, Header } from "@nestjs/common";
import { QueryBus } from "@nestjs/cqrs";
import { ContractHttpException } from "../../../../libs/api/contract-http.exception.js";
import { GetRegionReferenceQuery } from "./get-region-reference.query.js";

@Controller()
export class GetRegionReferenceHttpController {
  constructor(private readonly queryBus: QueryBus) {}

  @Get("region-partition/reference")
  @Header("Content-Type", "text/csv; charset=utf-8")
  async getRegionReference(): Promise<string> {
    const result = await this.queryBus.execute(new GetRegionReferenceQuery());
    return result.match(
      (reference) => reference,
      (error) => {
        throw new ContractHttpException(404, error.code, error.message);
      },
    );
  }
}
