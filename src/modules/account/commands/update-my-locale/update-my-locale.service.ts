import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { ok, type Result } from "neverthrow";
import { ACCOUNT_REPOSITORY, IDENTITY_PROVIDER } from "../../account.di-tokens.js";
import type { AccountRepositoryPort } from "../../database/account.repository.port.js";
import type { Account } from "../../domain/account.entity.js";
import type { AccountUpdateUnavailableError } from "../../domain/account.errors.js";
import type { IdentityProviderPort } from "../../domain/identity-provider.port.js";
import { UpdateMyLocaleCommand } from "./update-my-locale.command.js";

/**
 * Changes the caller's language: the identity provider first, then the account, the same
 * order as an edit of the details (ADR 0014). If the identity provider cannot be reached,
 * nothing has changed anywhere.
 */
@CommandHandler(UpdateMyLocaleCommand)
export class UpdateMyLocaleService implements ICommandHandler<UpdateMyLocaleCommand> {
  constructor(
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepositoryPort,
    @Inject(IDENTITY_PROVIDER) private readonly identity: IdentityProviderPort,
  ) {}

  async execute(command: UpdateMyLocaleCommand): Promise<Result<Account, AccountUpdateUnavailableError>> {
    const { account, locale } = command;
    // Outside any transaction: a database connection should not wait on another service.
    const written = await this.identity.updateLocale(account.subject, locale);
    if (written.isErr()) {
      return written.map(() => account);
    }
    account.changeLocale(locale);
    await this.accounts.saveLocale(account);
    return ok(account);
  }
}
