import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module.js';
import { WorkHttp } from './http.js';
import { LocalWorkSource } from './local.js';
import { GitHubWorkSource } from './github.js';
import { OdooWorkSource } from './odoo.js';
import { GoogleWorkSource } from './google.js';
import { WorkService } from './work.js';

@Module({
  imports: [LlmModule],
  providers: [
    WorkHttp,
    LocalWorkSource,
    GitHubWorkSource,
    OdooWorkSource,
    GoogleWorkSource,
    WorkService,
  ],
  exports: [WorkService, GoogleWorkSource],
})
export class WorkModule {}
