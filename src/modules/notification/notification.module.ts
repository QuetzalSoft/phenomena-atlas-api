import { type DynamicModule, Module } from "@nestjs/common";
import { PhenomenonModule } from "../phenomenon/phenomenon.public.js";
import { RegionModule } from "../region/region.public.js";
import { DeleteMySubscriptionHttpController } from "./commands/delete-my-subscription/delete-my-subscription.http.controller.js";
import { DeleteMySubscriptionService } from "./commands/delete-my-subscription/delete-my-subscription.service.js";
import { PutMySubscriptionHttpController } from "./commands/put-my-subscription/put-my-subscription.http.controller.js";
import { PutMySubscriptionService } from "./commands/put-my-subscription/put-my-subscription.service.js";
import { UnsubscribeHttpController } from "./commands/unsubscribe/unsubscribe.http.controller.js";
import { UnsubscribeService } from "./commands/unsubscribe/unsubscribe.service.js";
import { SubscriptionRepository } from "./database/subscription.repository.js";
import { SUBSCRIPTION_REPOSITORY, UNSUBSCRIBE_TOKEN_SECRET } from "./notification.di-tokens.js";
import { GetMySubscriptionQueryHandler } from "./queries/get-my-subscription/get-my-subscription.query-handler.js";
import { ListMySubscriptionsHttpController } from "./queries/list-my-subscriptions/list-my-subscriptions.http.controller.js";
import { ListMySubscriptionsQueryHandler } from "./queries/list-my-subscriptions/list-my-subscriptions.query-handler.js";

export interface NotificationOptions {
  /** The key unsubscribe tokens are signed with. ADR 0029. */
  unsubscribeTokenSecret: string;
}

/** Accounts following phenomena, and the links that stop them. ADR 0029. */
@Module({})
export class NotificationModule {
  static forRoot(options: NotificationOptions): DynamicModule {
    return {
      module: NotificationModule,
      imports: [PhenomenonModule, RegionModule],
      controllers: [ListMySubscriptionsHttpController, PutMySubscriptionHttpController, DeleteMySubscriptionHttpController, UnsubscribeHttpController],
      providers: [
        { provide: SUBSCRIPTION_REPOSITORY, useClass: SubscriptionRepository },
        { provide: UNSUBSCRIBE_TOKEN_SECRET, useValue: options.unsubscribeTokenSecret },
        PutMySubscriptionService,
        DeleteMySubscriptionService,
        UnsubscribeService,
        GetMySubscriptionQueryHandler,
        ListMySubscriptionsQueryHandler,
      ],
      exports: [UNSUBSCRIBE_TOKEN_SECRET],
    };
  }
}
