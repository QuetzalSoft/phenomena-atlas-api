import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { err, ok, type Result } from "neverthrow";
import { PhenomenonNotFoundError, PhenomenonReader } from "../../../phenomenon/phenomenon.public.js";
import { RegionReader } from "../../../region/region.public.js";
import type { SubscriptionRepositoryPort } from "../../database/subscription.repository.port.js";
import { checkSubscriptionRegions } from "../../domain/subscription.js";
import { EmailNotVerifiedError, PhenomenonNotAcceptingSubscriptionsError } from "../../domain/subscription.errors.js";
import { newSubscriptionNonce } from "../../domain/unsubscribe-token.js";
import { SUBSCRIPTION_REPOSITORY } from "../../notification.di-tokens.js";
import { PutMySubscriptionCommand, type PutMySubscriptionError } from "./put-my-subscription.command.js";

@CommandHandler(PutMySubscriptionCommand)
export class PutMySubscriptionService implements ICommandHandler<PutMySubscriptionCommand> {
  constructor(
    @Inject(SUBSCRIPTION_REPOSITORY) private readonly subscriptions: SubscriptionRepositoryPort,
    private readonly phenomena: PhenomenonReader,
    private readonly regions: RegionReader,
  ) {}

  execute({ accountId, phenomenonId, regions, emailVerified, callerSeesUnpublished }: PutMySubscriptionCommand): Promise<Result<void, PutMySubscriptionError>> {
    if (!emailVerified) {
      return Promise.resolve(err(new EmailNotVerifiedError()));
    }
    // The phenomenon and the partition stay as read until the subscription is stored, so it
    // is never saved for a phenomenon just archived or a region just retired.
    return this.subscriptions.transaction(async () => {
      const phenomenon = await this.phenomena.findShared(phenomenonId);
      if (!phenomenon || (phenomenon.status !== "published" && !callerSeesUnpublished)) {
        return err(new PhenomenonNotFoundError());
      }
      if (phenomenon.status !== "published") {
        return err(new PhenomenonNotAcceptingSubscriptionsError());
      }
      const current = regions === "all" ? new Set<number>() : await this.regions.findCurrentIdsShared([...new Set(regions)]);
      const checked = checkSubscriptionRegions(regions, current);
      if (checked.isErr()) {
        return err(checked.error);
      }
      await this.subscriptions.put({ accountId, phenomenonId, regions: checked.value, nonce: newSubscriptionNonce() });
      return ok(undefined);
    });
  }
}
