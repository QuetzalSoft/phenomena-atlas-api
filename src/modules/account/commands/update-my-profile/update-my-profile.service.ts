import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { err, type Result } from "neverthrow";
import { ACCOUNT_REPOSITORY, IDENTITY_PROVIDER } from "../../account.di-tokens.js";
import type { AccountRepositoryPort } from "../../database/account.repository.port.js";
import type { Account } from "../../domain/account.entity.js";
import type { EmailChangeNeedsConfirmationError } from "../../domain/account.errors.js";
import type { IdentityProviderPort, UpdateProfileError } from "../../domain/identity-provider.port.js";
import { applyProfileEdit } from "../apply-profile-edit.js";
import { ownProfileEdit } from "../own-profile-edit.js";
import { UpdateMyProfileCommand } from "./update-my-profile.command.js";

@CommandHandler(UpdateMyProfileCommand)
export class UpdateMyProfileService implements ICommandHandler<UpdateMyProfileCommand> {
  constructor(
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepositoryPort,
    @Inject(IDENTITY_PROVIDER) private readonly identity: IdentityProviderPort,
  ) {}

  async execute(command: UpdateMyProfileCommand): Promise<Result<Account, EmailChangeNeedsConfirmationError | UpdateProfileError>> {
    const edit = ownProfileEdit(command.account, command.edit);
    if (edit.isErr()) {
      return err(edit.error);
    }
    return applyProfileEdit(this.identity, this.accounts, command.account, edit.value);
  }
}
