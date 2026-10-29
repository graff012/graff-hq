import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Database } from './database/database.js';
import { TelegramRuntime } from './telegram/runtime.js';
import { ReminderScheduler } from './reminders/scheduler.js';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

type MigrationRow = {
  migration_name: string;
  checksum: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
};

/** Fail closed if migrations are missing, incomplete, or differ from this build. */
async function requireCurrentMigrations(db: Database): Promise<void> {
  const root = join(process.cwd(), 'prisma', 'migrations');
  const entries = await readdir(root, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  if (!names.length) throw new Error('MIGRATIONS_UNAVAILABLE');
  const expected = await Promise.all(
    names.map(async (name) => ({
      name,
      checksum: createHash('sha256')
        .update(await readFile(join(root, name, 'migration.sql')))
        .digest('hex'),
    })),
  );
  const rows = await db.$queryRaw<MigrationRow[]>`
    SELECT migration_name, checksum, finished_at, rolled_back_at
    FROM "_prisma_migrations"`;
  if (rows.some((row) => !row.finished_at && !row.rolled_back_at))
    throw new Error('MIGRATION_INCOMPLETE');
  if (
    expected.some(
      ({ name, checksum }) =>
        !rows.some(
          (row) =>
            row.migration_name === name &&
            row.checksum === checksum &&
            row.finished_at !== null &&
            row.rolled_back_at === null,
        ),
    )
  )
    throw new Error('MIGRATIONS_OUT_OF_DATE');
  // A newer database can be incompatible with an older app, even when every
  // migration known to the older app is present. Rolled-back records do not
  // represent the active schema and are intentionally ignored here.
  if (
    rows.some(
      (row) =>
        row.finished_at !== null &&
        row.rolled_back_at === null &&
        !expected.some(({ name }) => name === row.migration_name),
    )
  )
    throw new Error('MIGRATIONS_NEWER_THAN_APPLICATION');
}

@Controller()
export class HealthController {
  constructor(
    private readonly db: Database,
    private readonly telegram: TelegramRuntime,
    private readonly reminderScheduler: ReminderScheduler,
  ) {}
  @Get('health')
  health(): { status: string } {
    return { status: 'ok' };
  }
  @Get('ready')
  async ready(): Promise<{
    status: string;
    telegram: { enabled: boolean; ready: boolean };
    reminders: { enabled: boolean; ready: boolean };
  }> {
    try {
      await requireCurrentMigrations(this.db);
      const telegram = this.telegram.readiness;
      const reminders = this.reminderScheduler.readiness;
      if (!telegram.ready || !reminders.ready)
        throw new Error('DEPENDENCY_NOT_READY');
      return { status: 'ready', telegram, reminders };
    } catch {
      throw new ServiceUnavailableException('Dependencies not ready');
    }
  }
}
