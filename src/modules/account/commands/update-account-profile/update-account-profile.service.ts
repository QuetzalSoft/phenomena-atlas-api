import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { err, type Result } from "neverthrow";
import { Mailbox } from "../../../../libs/mail/mailbox.js";
import { ACCOUNT_REPOSITORY, IDENTITY_PROVIDER } from "../../account.di-tokens.js";
import type { AccountRepositoryPort } from "../../database/account.repository.port.js";
import type { Account } from "../../domain/account.entity.js";
import { AccountNotFoundError } from "../../domain/account.errors.js";
import type { IdentityProviderPort, UpdateProfileError } from "../../domain/identity-provider.port.js";
import { applyProfileEdit } from "../apply-profile-edit.js";
import { accountDetailsChangedMails } from "./account-details-changed.mail.js";
import { UpdateAccountProfileCommand } from "./update-account-profile.command.js";

/** An admin changes an account's details. The person is told by mail, unless it is the admin's own. */
@CommandHandler(UpdateAccountProfileCommand)
export class UpdateAccountProfileService implements ICommandHandler<UpdateAccountProfileCommand> {
  constructor(
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepositoryPort,
    @Inject(IDENTITY_PROVIDER) private readonly identity: IdentityProviderPort,
    private readonly mailbox: Mailbox,
  ) {}

  async execute(
    command: UpdateAccountProfileCommand,
  ): Promise<Result<Account, AccountNotFoundError | UpdateProfileError>> {
    const account = await this.accounts.findById(command.accountId);
    if (!account) {
      return err(new AccountNotFoundError());
    }
    const ownAccount = command.editedBy.id === account.id;
    return applyProfileEdit(this.identity, this.accounts, account, command.edit, async (before) => {
      if (ownAccount) {
        return;
      }
      for (const mail of accountDetailsChangedMails(before, account.toProps())) {
        await this.mailbox.post(mail);
      }
    });
  }
}
