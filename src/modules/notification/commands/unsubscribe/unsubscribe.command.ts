import { Command } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { SubscriptionNotFoundError } from "../../domain/subscription.errors.js";

/** Deletes the subscription whose unsubscribe token a mail carried. The token is the only authorization. */
export class UnsubscribeCommand extends Command<Result<void, SubscriptionNotFoundError>> {
  constructor(readonly token: string) {
    super();
  }
}
