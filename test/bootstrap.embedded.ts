import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { AppConfig } from '../src/config/config.js';
import { Database } from '../src/database/database.js';
import { HealthController } from '../src/health.js';
import { TelegramRuntime } from '../src/telegram/runtime.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

test('Nest module graph boots, reports readiness, and shuts down without network credentials', async () => {
  const embedded = await embeddedDatabase();
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(Database)
    .useValue(embedded.db)
    .overrideProvider(AppConfig)
    .useValue(makeConfig())
    .compile();
  const app = module.createNestApplication({ logger: false });
  try {
    await app.init();
    expect(app.get(HealthController).health()).toEqual({ status: 'ok' });
    expect(await app.get(HealthController).ready()).toEqual({
      status: 'ready',
      telegram: { enabled: false, ready: true },
      reminders: { enabled: false, ready: true },
    });
    expect(app.get(TelegramRuntime).readiness.ready).toBe(true);
  } finally {
    await app.close();
    await embedded.close();
  }
});
