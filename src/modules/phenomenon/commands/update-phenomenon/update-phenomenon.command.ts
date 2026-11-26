import { Command } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { PhenomenonDefinition } from "../../domain/phenomenon.entity.js";
import type {
  PhenomenonDefinitionError,
  PhenomenonNotFoundError,
  PhenomenonRevisionConflictError,
} from "../../domain/phenomenon.errors.js";

/**
 * Replaces a phenomenon's definition as a whole. An omitted refresh interval or category
 * keeps the current one; a null category leaves the phenomenon without one.
 */
export class UpdatePhenomenonCommand extends Command<
  Result<void, PhenomenonDefinitionError | PhenomenonNotFoundError | PhenomenonRevisionConflictError>
> {
  constructor(
    readonly id: number,
    readonly baseRevision: number,
    readonly definition: PhenomenonDefinition,
    readonly refreshIntervalMinutes?: number,
    readonly categoryId?: number | null,
  ) {
    super();
  }
}
