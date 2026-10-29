import { Module } from '@nestjs/common';
import { CareerHttp, CareerService } from './career.js';
import { CareerPreferenceService } from './preferences.js';
import { CareerAlertScheduler, CareerAlertService } from './alerts.js';
import { CareerDraftService } from './drafts.js';
import { LlmModule } from '../llm/llm.module.js';
import { CareerTrackingService } from './tracking.js';

@Module({
  imports: [LlmModule],
  providers: [
    CareerHttp,
    CareerService,
    CareerPreferenceService,
    CareerAlertScheduler,
    CareerAlertService,
    CareerDraftService,
    CareerTrackingService,
  ],
  exports: [
    CareerService,
    CareerPreferenceService,
    CareerAlertScheduler,
    CareerAlertService,
    CareerDraftService,
    CareerTrackingService,
  ],
})
export class CareerModule {}
