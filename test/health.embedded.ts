import 'reflect-metadata';
import { HealthController } from '../src/health.js';
import type { ReminderScheduler } from '../src/reminders/scheduler.js';
import type { TelegramRuntime } from '../src/telegram/runtime.js';
import { embeddedDatabase } from './embedded-database.js';

describe('migration readiness', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  let health: HealthController;

  beforeAll(async () => {
    embedded = await embeddedDatabase();
    const telegram = {
      readiness: { enabled: false, ready: true },
    } as TelegramRuntime;
    const reminders = {
      readiness: { enabled: false, ready: true },
    } as ReminderScheduler;
    health = new HealthController(embedded.db, telegram, reminders);
  });
  afterAll(async () => {
    await embedded.close();
  });

  test('accepts the current applied migration history', async () => {
    await expect(health.ready()).resolves.toMatchObject({ status: 'ready' });
  });

  test('rejects a database with an applied migration from a newer build', async () => {
    await embedded.db
      .$executeRaw`INSERT INTO "_prisma_migrations" (migration_name, checksum, finished_at)
      VALUES (${'newer_build_migration'}, ${'hash'}, NOW())`;
    await expect(health.ready()).rejects.toThrow('Dependencies not ready');
    await embedded.db
      .$executeRaw`DELETE FROM "_prisma_migrations" WHERE migration_name = ${'newer_build_migration'}`;
    await expect(health.ready()).resolves.toMatchObject({ status: 'ready' });
  });

  test('rejects an incomplete migration and allows a rolled-back attempt', async () => {
    await embedded.db
      .$executeRaw`INSERT INTO "_prisma_migrations" (migration_name, checksum)
      VALUES (${'incomplete_attempt'}, ${'hash'})`;
    await expect(health.ready()).rejects.toThrow('Dependencies not ready');
    await embedded.db
      .$executeRaw`UPDATE "_prisma_migrations" SET rolled_back_at = NOW()
      WHERE migration_name = ${'incomplete_attempt'}`;
    await expect(health.ready()).resolves.toMatchObject({ status: 'ready' });
  });

  test('rejects an unapplied or modified local migration', async () => {
    const rows = await embedded.db.$queryRaw<
      { migration_name: string; checksum: string }[]
    >`
      SELECT migration_name, checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1`;
    const latest = rows[0]!;
    await embedded.db
      .$executeRaw`UPDATE "_prisma_migrations" SET checksum = ${'wrong'}
      WHERE migration_name = ${latest.migration_name}`;
    await expect(health.ready()).rejects.toThrow('Dependencies not ready');
    await embedded.db
      .$executeRaw`UPDATE "_prisma_migrations" SET checksum = ${latest.checksum}
      WHERE migration_name = ${latest.migration_name}`;
    await embedded.db
      .$executeRaw`DELETE FROM "_prisma_migrations" WHERE migration_name = ${latest.migration_name}`;
    await expect(health.ready()).rejects.toThrow('Dependencies not ready');
  });

  test('rejects a database without Prisma migration history', async () => {
    await embedded.db.$executeRaw`DROP TABLE "_prisma_migrations"`;
    await expect(health.ready()).rejects.toThrow('Dependencies not ready');
  });
});
