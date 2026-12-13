import { Module } from '@nestjs/common';
import { CareerHttp, CareerService } from './career.js';
import { CareerPreferenceService } from './preferences.js';
import { CareerAlertScheduler, CareerAlertService } from './alerts.js';
import { CareerDraftService } from './drafts.js';
import { LlmModule } from '../llm/llm.module.js';
import { CareerTrackingService } from './tracking.js';
import { WorkModule } from '../work/work.module.js';
import { HhAlertService } from './hh-alerts.js';
import { HhAlertScheduler } from './hh-alert-scheduler.js';

@Module({
  imports: [LlmModule, WorkModule],
  providers: [
    CareerHttp,
    CareerService,
    CareerPreferenceService,
    CareerAlertScheduler,
    CareerAlertService,
    CareerDraftService,
    CareerTrackingService,
    HhAlertService,
    HhAlertScheduler,
  ],
  exports: [
    CareerService,
    CareerPreferenceService,
    CareerAlertScheduler,
    CareerAlertService,
    CareerDraftService,
    CareerTrackingService,
    HhAlertService,
  ],
})
export class CareerModule {}
