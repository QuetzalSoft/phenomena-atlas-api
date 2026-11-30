import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { err, ok, type Result } from "neverthrow";
import type { PhenomenonIndexSchedulerPort } from "../../database/phenomenon-index.scheduler.port.js";
import type { PhenomenonRepositoryPort } from "../../database/phenomenon.repository.port.js";
import { PhenomenonNotFoundError } from "../../domain/phenomenon.errors.js";
import { PHENOMENON_INDEX_SCHEDULER, PHENOMENON_REPOSITORY } from "../../phenomenon.di-tokens.js";
import { ChangePhenomenonStatusCommand, type ChangePhenomenonStatusError } from "./change-phenomenon-status.command.js";

@CommandHandler(ChangePhenomenonStatusCommand)
export class ChangePhenomenonStatusService implements ICommandHandler<ChangePhenomenonStatusCommand> {
  constructor(
    @Inject(PHENOMENON_REPOSITORY) private readonly phenomena: PhenomenonRepositoryPort,
    @Inject(PHENOMENON_INDEX_SCHEDULER) private readonly indexes: PhenomenonIndexSchedulerPort,
  ) {}

  execute({ id, baseRevision, status }: ChangePhenomenonStatusCommand): Promise<Result<void, ChangePhenomenonStatusError>> {
    return this.phenomena.transaction(async () => {
      const phenomenon = await this.phenomena.findForUpdate(id);
      if (!phenomenon) {
        return err(new PhenomenonNotFoundError());
      }
      const changed = phenomenon.changeStatus(status, baseRevision);
      if (changed.isErr()) {
        return err(changed.error);
      }
      await this.phenomena.save(phenomenon);
      // In the same transaction, so the schedule exists exactly while the phenomenon is
      // published. Publishing also queues a first computation; until it runs, the phenomenon
      // keeps the index it had, or has none (ADR 0018).
      if (status === "published") {
        await this.indexes.schedule(id, phenomenon.refreshIntervalMinutes);
        await this.indexes.recomputeNow(id);
      } else {
        await this.indexes.unschedule(id);
      }
      return ok(undefined);
    });
  }
}
