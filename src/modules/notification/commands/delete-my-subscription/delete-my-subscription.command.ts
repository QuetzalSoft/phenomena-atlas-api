import { Command } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { SubscriptionNotFoundError } from "../../domain/subscription.errors.js";

/** Stops following a phenomenon, whatever its status. */
export class DeleteMySubscriptionCommand extends Command<Result<void, SubscriptionNotFoundError>> {
  constructor(
    readonly accountId: string,
    readonly phenomenonId: number,
  ) {
    super();
  }
}
