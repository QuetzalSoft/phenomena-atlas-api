import { Command } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { Locale } from "../../../../libs/locale/locale.js";
import type { Account } from "../../domain/account.entity.js";
import type { AccountUpdateUnavailableError } from "../../domain/account.errors.js";

export class UpdateMyLocaleCommand extends Command<Result<Account, AccountUpdateUnavailableError>> {
  constructor(
    readonly account: Account,
    readonly locale: Locale,
  ) {
    super();
  }
}
