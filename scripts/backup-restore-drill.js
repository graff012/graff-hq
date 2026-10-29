import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import console from 'node:console';
import { parse } from 'dotenv';
import { Client } from 'pg';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const restoreDatabase = 'graffhq_restore_drill';
const dumpPath = resolve(root, '.backups', 'drill.dump');

let client;

try {
  const envContent = readFileSync(resolve(root, '.env'), 'utf-8');
  const settings = parse(envContent);

  const liveUrl = new URL(settings.DATABASE_URL);
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(liveUrl.hostname) ||
    liveUrl.port !== (settings.POSTGRES_PORT || '55432')
  ) {
    throw new Error('LOCAL_COMPOSE_DATABASE_REQUIRED');
  }

  console.log('1. Starting backup drill via pg_dump in Docker...');
  const dumpResult = spawnSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'sh',
      '-c',
      'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc ' +
        '--exclude-table-data="public.\\"TelegramUpdate\\"" ' +
        '--exclude-table-data="public.\\"PendingAction\\"" ' +
        '--exclude-table-data="public.\\"OutboundMessage\\""',
    ],
    {
      cwd: root,
      maxBuffer: 50 * 1024 * 1024,
    },
  );

  if (dumpResult.status !== 0 || !dumpResult.stdout.length) {
    throw new Error('PG_DUMP_FAILED');
  }

  const backupsDir = resolve(root, '.backups');
  spawnSync('mkdir', ['-p', backupsDir]);
  writeFileSync(dumpPath, dumpResult.stdout);
  console.log(
    `2. Backup dump created successfully (${dumpResult.stdout.length} bytes).`,
  );

  console.log(`3. Preparing clean restore database "${restoreDatabase}"...`);
  client = new Client({
    connectionString: liveUrl.toString(),
    connectionTimeoutMillis: 5000,
  });
  await client.connect();

  await client.query(`DROP DATABASE IF EXISTS "${restoreDatabase}"`);
  await client.query(`CREATE DATABASE "${restoreDatabase}"`);
  await client.end();
  client = undefined;

  console.log(`4. Restoring dump into "${restoreDatabase}"...`);
  const restoreResult = spawnSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'sh',
      '-c',
      `pg_restore -U "$POSTGRES_USER" -d "${restoreDatabase}" --no-owner --exit-on-error`,
    ],
    {
      cwd: root,
      input: dumpResult.stdout,
    },
  );

  if (restoreResult.status !== 0) {
    console.error(restoreResult.stderr?.toString());
    throw new Error('PG_RESTORE_FAILED');
  }

  console.log('5. Verifying restored tables and migrations...');
  const restoreUrl = new URL(liveUrl);
  restoreUrl.pathname = `/${restoreDatabase}`;

  const verifyClient = new Client({
    connectionString: restoreUrl.toString(),
    connectionTimeoutMillis: 5000,
  });
  await verifyClient.connect();

  const migrationRes = await verifyClient.query(
    'SELECT count(*)::int as count FROM "_prisma_migrations" WHERE finished_at IS NOT NULL',
  );
  const taskRes = await verifyClient.query(
    'SELECT count(*)::int as count FROM "Task"',
  );
  const userRes = await verifyClient.query(
    'SELECT count(*)::int as count FROM "User"',
  );

  console.log(
    `   Verified: ${migrationRes.rows[0].count} migrations, ${taskRes.rows[0].count} tasks, ${userRes.rows[0].count} users restored.`,
  );
  await verifyClient.end();

  console.log('6. Cleaning up temporary restore database...');
  client = new Client({
    connectionString: liveUrl.toString(),
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS "${restoreDatabase}"`);
  await client.end();
  client = undefined;

  rmSync(dumpPath, { force: true });
  console.log('✔ Native backup and restore drill passed successfully.');
} catch (error) {
  console.error(`Restore drill failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await client?.end().catch(() => undefined);
  rmSync(dumpPath, { force: true });
}
