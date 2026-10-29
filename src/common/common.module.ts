import { Global, Module } from '@nestjs/common';
import { JsonLogger } from './logger.js';

@Global()
@Module({ providers: [JsonLogger], exports: [JsonLogger] })
export class CommonModule {}
