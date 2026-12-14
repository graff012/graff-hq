import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module.js';
import { KnowledgeService } from './knowledge.js';

@Module({
  imports: [LlmModule],
  providers: [KnowledgeService],
  exports: [KnowledgeService],
})
export class KnowledgeModule {}
