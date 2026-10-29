import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module.js';
import { Orchestrator } from './orchestrator.js';

@Module({
  imports: [LlmModule],
  providers: [Orchestrator],
  exports: [Orchestrator],
})
export class OrchestratorModule {}
