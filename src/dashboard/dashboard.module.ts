import { Module } from '@nestjs/common';
import { CareerModule } from '../career/career.module.js';
import { LlmModule } from '../llm/llm.module.js';
import { MtprotoModule } from '../research/mtproto.module.js';
import { XResearchService } from '../research/x-service.js';
import { TasksModule } from '../tasks/tasks.js';
import { WorkModule } from '../work/work.module.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.js';

@Module({
  imports: [LlmModule, MtprotoModule, CareerModule, WorkModule, TasksModule],
  controllers: [DashboardController],
  providers: [XResearchService, DashboardService],
  exports: [DashboardService],
})
export class DashboardModule {}
