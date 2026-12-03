import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { err, ok, type Result } from "neverthrow";
import { CategoryReader } from "../../../category/category.public.js";
import type { PhenomenonRepositoryPort } from "../../database/phenomenon.repository.port.js";
import { Phenomenon } from "../../domain/phenomenon.entity.js";
import { type PhenomenonDefinitionError, UnknownCategoryError } from "../../domain/phenomenon.errors.js";
import { PHENOMENON_REPOSITORY } from "../../phenomenon.di-tokens.js";
import { CreatePhenomenonCommand } from "./create-phenomenon.command.js";

@CommandHandler(CreatePhenomenonCommand)
export class CreatePhenomenonService implements ICommandHandler<CreatePhenomenonCommand> {
  constructor(
    @Inject(PHENOMENON_REPOSITORY) private readonly phenomena: PhenomenonRepositoryPort,
    private readonly categories: CategoryReader,
  ) {}

  async execute({ definition, categoryId }: CreatePhenomenonCommand): Promise<Result<number, PhenomenonDefinitionError>> {
    const checked = Phenomenon.checkNew(definition, categoryId);
    if (checked.isErr()) {
      return err(checked.error);
    }
    // The category is held until the phenomenon is stored, so it cannot be deleted in between.
    return this.phenomena.transaction(async () => {
      if (categoryId !== null && !(await this.categories.existsShared(categoryId))) {
        return err(new UnknownCategoryError());
      }
      return ok(await this.phenomena.insert(checked.value));
    });
  }
}
