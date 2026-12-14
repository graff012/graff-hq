import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module.js';
import { OperatorAlertService } from './operator-alerts.js';

@Module({
  imports: [LlmModule],
  providers: [OperatorAlertService],
  exports: [OperatorAlertService],
})
export class OpsModule {}
