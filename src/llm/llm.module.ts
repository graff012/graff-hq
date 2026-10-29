import { Module } from '@nestjs/common';
import { AppConfig } from '../config/config.js';
import { AiBudget } from './budget.js';
import {
  LLM_PROVIDER,
  OpenAiProvider,
  DeepSeekProvider,
  DisabledProvider,
} from './provider.js';

@Module({
  providers: [
    AiBudget,
    {
      provide: LLM_PROVIDER,
      inject: [AppConfig],
      useFactory: (config: AppConfig) =>
        !config.aiEnabled
          ? new DisabledProvider()
          : config.values.LLM_PROVIDER === 'deepseek'
            ? new DeepSeekProvider(config.values)
            : new OpenAiProvider(config.values),
    },
  ],
  exports: [AiBudget, LLM_PROVIDER],
})
export class LlmModule {}
