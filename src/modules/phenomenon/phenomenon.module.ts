import { Module } from "@nestjs/common";
import { CategoryModule } from "../category/category.public.js";
import { ChangePhenomenonStatusHttpController } from "./commands/change-phenomenon-status/change-phenomenon-status.http.controller.js";
import { ChangePhenomenonStatusService } from "./commands/change-phenomenon-status/change-phenomenon-status.service.js";
import { CreatePhenomenonHttpController } from "./commands/create-phenomenon/create-phenomenon.http.controller.js";
import { CreatePhenomenonService } from "./commands/create-phenomenon/create-phenomenon.service.js";
import { DeletePhenomenonHttpController } from "./commands/delete-phenomenon/delete-phenomenon.http.controller.js";
import { DeletePhenomenonService } from "./commands/delete-phenomenon/delete-phenomenon.service.js";
import { PhenomenonIndexJobs } from "./commands/recompute-index/phenomenon-index.jobs.js";
import { UpdatePhenomenonHttpController } from "./commands/update-phenomenon/update-phenomenon.http.controller.js";
import { UpdatePhenomenonService } from "./commands/update-phenomenon/update-phenomenon.service.js";
import { PhenomenonIndexCalculator } from "./database/phenomenon-index.calculator.js";
import { PhenomenonIndexHistory } from "./database/phenomenon-index-history.js";
import { PhenomenonIndexRebuildRequests } from "./database/phenomenon-index-rebuild.requests.js";
import { PhenomenonIndexRebuilder } from "./database/phenomenon-index.rebuilder.js";
import { PhenomenonIndexScheduler } from "./database/phenomenon-index.scheduler.js";
import { PhenomenonReader } from "./database/phenomenon.reader.js";
import { PhenomenonRepository } from "./database/phenomenon.repository.js";
import { PHENOMENON_INDEX_CALCULATOR, PHENOMENON_INDEX_SCHEDULER, PHENOMENON_REPOSITORY } from "./phenomenon.di-tokens.js";
import { GetIndexHistoryRebuildHttpController } from "./queries/get-index-history-rebuild/get-index-history-rebuild.http.controller.js";
import { GetIndexHistoryRebuildQueryHandler } from "./queries/get-index-history-rebuild/get-index-history-rebuild.query-handler.js";
import { GetPhenomenonIndexHistoryHttpController } from "./queries/get-phenomenon-index-history/get-phenomenon-index-history.http.controller.js";
import { GetPhenomenonIndexHistoryQueryHandler } from "./queries/get-phenomenon-index-history/get-phenomenon-index-history.query-handler.js";
import { GetPhenomenonIndexSnapshotHttpController } from "./queries/get-phenomenon-index-snapshot/get-phenomenon-index-snapshot.http.controller.js";
import { GetPhenomenonIndexSnapshotQueryHandler } from "./queries/get-phenomenon-index-snapshot/get-phenomenon-index-snapshot.query-handler.js";
import { GetPhenomenonIndexHttpController } from "./queries/get-phenomenon-index/get-phenomenon-index.http.controller.js";
import { GetPhenomenonIndexQueryHandler } from "./queries/get-phenomenon-index/get-phenomenon-index.query-handler.js";
import { GetPhenomenonHttpController } from "./queries/get-phenomenon/get-phenomenon.http.controller.js";
import { GetPhenomenonQueryHandler } from "./queries/get-phenomenon/get-phenomenon.query-handler.js";
import { ListPhenomenaHttpController } from "./queries/list-phenomena/list-phenomena.http.controller.js";
import { ListPhenomenaQueryHandler } from "./queries/list-phenomena/list-phenomena.query-handler.js";

@Module({
  imports: [CategoryModule],
  controllers: [
    ListPhenomenaHttpController,
    GetPhenomenonHttpController,
    GetPhenomenonIndexHttpController,
    GetPhenomenonIndexHistoryHttpController,
    GetIndexHistoryRebuildHttpController,
    GetPhenomenonIndexSnapshotHttpController,
    CreatePhenomenonHttpController,
    UpdatePhenomenonHttpController,
    ChangePhenomenonStatusHttpController,
    DeletePhenomenonHttpController,
  ],
  providers: [
    { provide: PHENOMENON_REPOSITORY, useClass: PhenomenonRepository },
    { provide: PHENOMENON_INDEX_CALCULATOR, useClass: PhenomenonIndexCalculator },
    { provide: PHENOMENON_INDEX_SCHEDULER, useClass: PhenomenonIndexScheduler },
    PhenomenonIndexJobs,
    PhenomenonIndexHistory,
    PhenomenonIndexRebuildRequests,
    PhenomenonIndexRebuilder,
    ListPhenomenaQueryHandler,
    GetPhenomenonQueryHandler,
    GetPhenomenonIndexQueryHandler,
    GetPhenomenonIndexHistoryQueryHandler,
    GetIndexHistoryRebuildQueryHandler,
    GetPhenomenonIndexSnapshotQueryHandler,
    CreatePhenomenonService,
    UpdatePhenomenonService,
    ChangePhenomenonStatusService,
    DeletePhenomenonService,
    PhenomenonReader,
  ],
  exports: [PhenomenonReader, PhenomenonIndexRebuildRequests],
})
export class PhenomenonModule {}
