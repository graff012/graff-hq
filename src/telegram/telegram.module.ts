import { Module } from '@nestjs/common';
import { TasksModule } from '../tasks/tasks.js';
import { OrchestratorModule } from '../orchestrator/orchestrator.module.js';
import { Inbox } from './inbox.js';
import { Dispatcher } from './dispatcher.js';
import { Outbox } from './outbox.js';
import { Retention } from './retention.js';
import { TelegramRuntime } from './runtime.js';
import { ProductivityModule } from '../productivity.module.js';
import { ActionExecutor } from './actions.js';
import { WorkModule } from '../work/work.module.js';
import { BriefingScheduler } from '../work/briefing-scheduler.js';
import { LlmModule } from '../llm/llm.module.js';
import { VoiceGateway, VoiceService } from './voice.js';
import { ResearchService } from '../research/research.js';
import { CareerModule } from '../career/career.module.js';
import { XResearchService } from '../research/x-service.js';
import { ResearchDigestService } from '../research/digest.js';
import { CompoundPlanService } from '../productivity/compound-plan.js';
import { OpsModule } from '../ops/ops.module.js';
import { KnowledgeModule } from '../knowledge/knowledge.module.js';
import { MediaModule } from '../media/media.module.js';
import { MtprotoModule } from '../research/mtproto.module.js';
import { DashboardModule } from '../dashboard/dashboard.module.js';

@Module({
  imports: [
    TasksModule,
    OrchestratorModule,
    ProductivityModule,
    WorkModule,
    LlmModule,
    CareerModule,
    OpsModule,
    KnowledgeModule,
    MediaModule,
    MtprotoModule,
    DashboardModule,
  ],
  providers: [
    Inbox,
    Dispatcher,
    Outbox,
    Retention,
    TelegramRuntime,
    ActionExecutor,
    BriefingScheduler,
    VoiceGateway,
    VoiceService,
    ResearchService,
    XResearchService,
    ResearchDigestService,
    CompoundPlanService,
  ],
  exports: [TelegramRuntime],
})
export class TelegramModule {}
