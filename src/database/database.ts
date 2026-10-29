import {
  Global,
  Injectable,
  Module,
  type BeforeApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { AppConfig } from '../config/config.js';

@Injectable()
export class Database
  extends PrismaClient
  implements OnModuleInit, BeforeApplicationShutdown
{
  constructor(config: AppConfig) {
    super({
      adapter: new PrismaPg({
        connectionString: config.values.DATABASE_URL,
        max: 5,
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 30000,
      }),
      log: [],
    });
  }
  async onModuleInit(): Promise<void> {
    await this.$connect();
  }
  // Transport onModuleDestroy hooks drain work before this later lifecycle phase.
  async beforeApplicationShutdown(): Promise<void> {
    await this.$disconnect();
  }
}

@Global()
@Module({ providers: [Database], exports: [Database] })
export class DatabaseModule {}
