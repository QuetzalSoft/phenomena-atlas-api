import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { err, ok, type Result } from "neverthrow";
import type { SubscriptionRepositoryPort } from "../../database/subscription.repository.port.js";
import { SubscriptionNotFoundError } from "../../domain/subscription.errors.js";
import { checkUnsubscribeToken, subscriptionIdOfToken } from "../../domain/unsubscribe-token.js";
import { SUBSCRIPTION_REPOSITORY, UNSUBSCRIBE_TOKEN_SECRET } from "../../notification.di-tokens.js";
import { UnsubscribeCommand } from "./unsubscribe.command.js";

@CommandHandler(UnsubscribeCommand)
export class UnsubscribeService implements ICommandHandler<UnsubscribeCommand> {
  constructor(
    @Inject(SUBSCRIPTION_REPOSITORY) private readonly subscriptions: SubscriptionRepositoryPort,
    @Inject(UNSUBSCRIBE_TOKEN_SECRET) private readonly secret: string,
  ) {}

  /**
   * A token that is not one, that names no subscription, or whose signature does not match the
   * subscription's nonce under the current secret, all answer the same: no such subscription.
   */
  async execute({ token }: UnsubscribeCommand): Promise<Result<void, SubscriptionNotFoundError>> {
    const id = subscriptionIdOfToken(token);
    const subscription = id === undefined ? undefined : await this.subscriptions.findSigned(id);
    if (!subscription || !checkUnsubscribeToken(this.secret, token, subscription)) {
      return err(new SubscriptionNotFoundError());
    }
    // Deleted only if it still has the nonce that was checked.
    return (await this.subscriptions.deleteSigned(subscription)) ? ok(undefined) : err(new SubscriptionNotFoundError());
  }
}
