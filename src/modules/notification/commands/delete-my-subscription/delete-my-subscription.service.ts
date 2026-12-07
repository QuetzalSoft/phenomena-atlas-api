import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { err, ok, type Result } from "neverthrow";
import type { SubscriptionRepositoryPort } from "../../database/subscription.repository.port.js";
import { SubscriptionNotFoundError } from "../../domain/subscription.errors.js";
import { SUBSCRIPTION_REPOSITORY } from "../../notification.di-tokens.js";
import { DeleteMySubscriptionCommand } from "./delete-my-subscription.command.js";

@CommandHandler(DeleteMySubscriptionCommand)
export class DeleteMySubscriptionService implements ICommandHandler<DeleteMySubscriptionCommand> {
  constructor(@Inject(SUBSCRIPTION_REPOSITORY) private readonly subscriptions: SubscriptionRepositoryPort) {}

  async execute({ accountId, phenomenonId }: DeleteMySubscriptionCommand): Promise<Result<void, SubscriptionNotFoundError>> {
    return (await this.subscriptions.deleteMine(accountId, phenomenonId)) ? ok(undefined) : err(new SubscriptionNotFoundError());
  }
}
