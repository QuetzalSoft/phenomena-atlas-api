import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { err, ok, type Result } from "neverthrow";
import { CategoryReader } from "../../../category/category.public.js";
import type { PhenomenonIndexSchedulerPort } from "../../database/phenomenon-index.scheduler.port.js";
import type { PhenomenonRepositoryPort } from "../../database/phenomenon.repository.port.js";
import {
  type PhenomenonDefinitionError,
  PhenomenonNotFoundError,
  type PhenomenonRevisionConflictError,
  UnknownCategoryError,
} from "../../domain/phenomenon.errors.js";
import { PHENOMENON_INDEX_SCHEDULER, PHENOMENON_REPOSITORY } from "../../phenomenon.di-tokens.js";
import { UpdatePhenomenonCommand } from "./update-phenomenon.command.js";

@CommandHandler(UpdatePhenomenonCommand)
export class UpdatePhenomenonService implements ICommandHandler<UpdatePhenomenonCommand> {
  constructor(
    @Inject(PHENOMENON_REPOSITORY) private readonly phenomena: PhenomenonRepositoryPort,
    @Inject(PHENOMENON_INDEX_SCHEDULER) private readonly indexes: PhenomenonIndexSchedulerPort,
    private readonly categories: CategoryReader,
  ) {}

  execute({
    id,
    baseRevision,
    definition,
    settings,
    categoryId,
    formalComplaint,
  }: UpdatePhenomenonCommand): Promise<Result<void, PhenomenonDefinitionError | PhenomenonNotFoundError | PhenomenonRevisionConflictError>> {
    // Nothing is written before the checks pass, so a refusal needs no rollback.
    return this.phenomena.transaction(async () => {
      const phenomenon = await this.phenomena.findForUpdate(id);
      if (!phenomenon) {
        return err(new PhenomenonNotFoundError());
      }
      const previousInterval = phenomenon.refreshIntervalMinutes;
      const redefined = phenomenon.redefine(definition, baseRevision, settings, categoryId, formalComplaint);
      if (redefined.isErr()) {
        return err(redefined.error);
      }
      // Held until the transaction ends, so the category cannot be deleted before the save.
      if (typeof categoryId === "number" && !(await this.categories.existsShared(categoryId))) {
        return err(new UnknownCategoryError());
      }
      await this.phenomena.save(phenomenon);
      // Only a published phenomenon has a schedule and an index. Any change to it that can
      // change its map is recomputed at once, in the same transaction (ADR 0018); one to the
      // formal complaint alone is not (ADR 0030).
      if (phenomenon.status === "published" && phenomenon.mapChanged) {
        if (phenomenon.refreshIntervalMinutes !== previousInterval) {
          await this.indexes.schedule(id, phenomenon.refreshIntervalMinutes);
        }
        await this.indexes.recomputeNow(id);
      }
      return ok(undefined);
    });
  }
}
