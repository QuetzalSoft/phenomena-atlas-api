import { Query } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { PartitionNotLoadedError } from "../../domain/region.errors.js";

/** The regions of the latest partition version as CSV text: regionId, name, municipalityCode. */
export class GetRegionReferenceQuery extends Query<Result<string, PartitionNotLoadedError>> {}
