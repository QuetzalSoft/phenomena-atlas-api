import { Command } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { FormalComplaint, IndexSettingsChange, PhenomenonDefinition } from "../../domain/phenomenon.entity.js";
import type {
  PhenomenonDefinitionError,
  PhenomenonNotFoundError,
  PhenomenonRevisionConflictError,
} from "../../domain/phenomenon.errors.js";

/**
 * Replaces a phenomenon's definition as a whole. An omitted index setting, notification
 * settings, category or formal complaint keeps the current one; a null category leaves the
 * phenomenon without one, and null notification settings turn notifications off.
 */
export class UpdatePhenomenonCommand extends Command<
  Result<void, PhenomenonDefinitionError | PhenomenonNotFoundError | PhenomenonRevisionConflictError>
> {
  constructor(
    readonly id: number,
    readonly baseRevision: number,
    readonly definition: PhenomenonDefinition,
    readonly settings: IndexSettingsChange = {},
    readonly categoryId?: number | null,
    readonly formalComplaint?: FormalComplaint,
  ) {
    super();
  }
}
