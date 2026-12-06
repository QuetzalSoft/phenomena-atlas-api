import { type DynamicModule, Module } from "@nestjs/common";
import { defaultDailyNotificationMailLimit } from "../../configs/app.config.js";
import { PhenomenonModule } from "../phenomenon/phenomenon.public.js";
import { RegionModule } from "../region/region.public.js";
import { DeleteMySubscriptionHttpController } from "./commands/delete-my-subscription/delete-my-subscription.http.controller.js";
import { DeleteMySubscriptionService } from "./commands/delete-my-subscription/delete-my-subscription.service.js";
import { PutMySubscriptionHttpController } from "./commands/put-my-subscription/put-my-subscription.http.controller.js";
import { PutMySubscriptionService } from "./commands/put-my-subscription/put-my-subscription.service.js";
import { UnsubscribeHttpController } from "./commands/unsubscribe/unsubscribe.http.controller.js";
import { UnsubscribeService } from "./commands/unsubscribe/unsubscribe.service.js";
import { IndexAlertDetector } from "./database/index-alert-detector.js";
import { IndexAlertJobs } from "./database/index-alert.jobs.js";
import { NotificationDeliverer } from "./database/notification-deliverer.js";
import { SubscriptionRepository } from "./database/subscription.repository.js";
import { NOTIFICATION_OPTIONS, type NotificationJobOptions, SUBSCRIPTION_REPOSITORY, UNSUBSCRIBE_TOKEN_SECRET } from "./notification.di-tokens.js";
import { GetMySubscriptionQueryHandler } from "./queries/get-my-subscription/get-my-subscription.query-handler.js";
import { ListMySubscriptionsHttpController } from "./queries/list-my-subscriptions/list-my-subscriptions.http.controller.js";
import { ListMyNotificationsHttpController } from "./queries/list-my-notifications/list-my-notifications.http.controller.js";
import { ListMyNotificationsQueryHandler } from "./queries/list-my-notifications/list-my-notifications.query-handler.js";
import { ListMySubscriptionsQueryHandler } from "./queries/list-my-subscriptions/list-my-subscriptions.query-handler.js";

export interface NotificationOptions extends Partial<NotificationJobOptions> {
  /** The key unsubscribe tokens are signed with. ADR 0029. */
  unsubscribeTokenSecret: string;
}

/** On, with the default daily limit, linking to the local web: what an option left out means. */
const defaultJobOptions: NotificationJobOptions = { enabled: true, dailyMailLimit: defaultDailyNotificationMailLimit, webBaseUrl: "http://localhost:3000" };

/** Accounts following phenomena, the mail that tells them when an index worsens, and the links that stop it. ADR 0029. */
@Module({})
export class NotificationModule {
  static forRoot(options: NotificationOptions): DynamicModule {
    return {
      module: NotificationModule,
      imports: [PhenomenonModule, RegionModule],
      controllers: [ListMySubscriptionsHttpController, PutMySubscriptionHttpController, DeleteMySubscriptionHttpController, UnsubscribeHttpController, ListMyNotificationsHttpController],
      providers: [
        { provide: SUBSCRIPTION_REPOSITORY, useClass: SubscriptionRepository },
        { provide: UNSUBSCRIBE_TOKEN_SECRET, useValue: options.unsubscribeTokenSecret },
        PutMySubscriptionService,
        DeleteMySubscriptionService,
        UnsubscribeService,
        GetMySubscriptionQueryHandler,
        ListMySubscriptionsQueryHandler,
        ListMyNotificationsQueryHandler,
        {
          provide: NOTIFICATION_OPTIONS,
          useValue: {
            enabled: options.enabled ?? defaultJobOptions.enabled,
            dailyMailLimit: options.dailyMailLimit ?? defaultJobOptions.dailyMailLimit,
            webBaseUrl: options.webBaseUrl ?? defaultJobOptions.webBaseUrl,
          } satisfies NotificationJobOptions,
        },
        IndexAlertDetector,
        NotificationDeliverer,
        IndexAlertJobs,
      ],
      exports: [UNSUBSCRIBE_TOKEN_SECRET],
    };
  }
}
