import { type DynamicModule, Module } from "@nestjs/common";
import { CqrsModule } from "@nestjs/cqrs";
import type { AppConfig } from "./configs/app.config.js";
import { DatabaseModule } from "./libs/db/database.module.js";
import { JobsModule } from "./libs/jobs/jobs.module.js";
import { IdentityModule } from "./libs/identity/identity.module.js";
import { MailModule } from "./libs/mail/mail.module.js";
import { AccountModule } from "./modules/account/account.module.js";
import { CategoryModule } from "./modules/category/category.module.js";
import { IncidentReportModule } from "./modules/incident-report/incident-report.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { NotificationModule } from "./modules/notification/notification.module.js";
import { PhenomenonModule } from "./modules/phenomenon/phenomenon.module.js";
import { RegionModule } from "./modules/region/region.module.js";

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [CqrsModule.forRoot(), DatabaseModule.forRoot({ url: config.databaseUrl }), JobsModule.forRoot({ url: config.databaseUrl, workers: config.jobWorkers }), IdentityModule.forRoot(config.keycloakAdmin), MailModule.forRoot(config.mail), HealthModule, AccountModule, RegionModule, CategoryModule, PhenomenonModule, IncidentReportModule, NotificationModule.forRoot({ unsubscribeTokenSecret: config.unsubscribeTokenSecret, ...config.notifications })],
    };
  }
}
