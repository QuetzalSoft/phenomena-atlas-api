import { Command } from "@nestjs/cqrs";
import type { Result } from "neverthrow";
import type { PhenomenonNotFoundError } from "../../../phenomenon/phenomenon.public.js";
import type { SubscriptionRegions } from "../../domain/subscription.js";
import type {
  EmailNotVerifiedError,
  PhenomenonNotAcceptingSubscriptionsError,
  SubscriptionRegionNotFoundError,
} from "../../domain/subscription.errors.js";

export type PutMySubscriptionError =
  | EmailNotVerifiedError
  | PhenomenonNotFoundError
  | PhenomenonNotAcceptingSubscriptionsError
  | SubscriptionRegionNotFoundError;

/** Follows a published phenomenon, or changes which of its regions the account follows. */
export class PutMySubscriptionCommand extends Command<Result<void, PutMySubscriptionError>> {
  constructor(
    readonly accountId: string,
    readonly phenomenonId: number,
    readonly regions: SubscriptionRegions,
    /** From the caller's token. A token without the claim counts as not verified. */
    readonly emailVerified: boolean,
    /** Admins see drafts and archived phenomena; anyone else is told they do not exist. */
    readonly callerSeesUnpublished: boolean,
  ) {
    super();
  }
}
