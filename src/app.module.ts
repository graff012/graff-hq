import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.js';
import { DatabaseModule } from './database/database.js';
import { AuthModule } from './auth/auth.js';
import { CommonModule } from './common/common.module.js';
import { TelegramModule } from './telegram/telegram.module.js';
import { HealthController } from './health.js';
import { SiteController } from './site.js';
import { ProductivityModule } from './productivity.module.js';
import { OpsModule } from './ops/ops.module.js';
import { KnowledgeModule } from './knowledge/knowledge.module.js';
import { MediaModule } from './media/media.module.js';
import { MtprotoModule } from './research/mtproto.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';

@Module({
  imports: [
    ConfigModule,
    CommonModule,
    DatabaseModule,
    AuthModule,
    ProductivityModule,
    OpsModule,
    KnowledgeModule,
    MediaModule,
    MtprotoModule,
    DashboardModule,
    TelegramModule,
  ],
  controllers: [HealthController, SiteController],
})
export class AppModule {}
