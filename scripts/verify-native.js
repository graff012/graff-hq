import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import console from 'node:console';
import { parse } from 'dotenv';
import { Client } from 'pg';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const testDatabase = 'graffhq_test';
let client;

try {
  const settings = parse(readFileSync(resolve(root, '.env')));
  const liveUrl = new URL(settings.DATABASE_URL);
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(liveUrl.hostname) ||
    liveUrl.port !== (settings.POSTGRES_PORT || '55432') ||
    decodeURIComponent(liveUrl.pathname.slice(1)) !==
      (settings.POSTGRES_DB || 'graffhq') ||
    decodeURIComponent(liveUrl.pathname.slice(1)) === testDatabase
  ) {
    throw new Error('LOCAL_COMPOSE_DATABASE_REQUIRED');
  }

  client = new Client({
    connectionString: liveUrl.toString(),
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  const exists = await client.query(
    'SELECT 1 FROM pg_database WHERE datname = $1',
    [testDatabase],
  );
  if (!exists.rows.length) {
    try {
      await client.query('CREATE DATABASE "graffhq_test"');
    } catch (error) {
      if (error.code !== '42P04') throw error;
    }
  }
  await client.end();
  client = undefined;

  const testUrl = new URL(liveUrl);
  testUrl.pathname = `/${testDatabase}`;
  const env = {
    ...process.env,
    DATABASE_URL: testUrl.toString(),
    TEST_DATABASE_URL: testUrl.toString(),
    TEST_REDIS_URL: settings.REDIS_URL || 'redis://localhost:56379',
    LLM_PROVIDER: 'none',
    TELEGRAM_BOT_TOKEN: '',
  };
  console.log(
    'Running migrations and integration tests in graffhq_test. This test database is cleared by the suite.',
  );
  for (const command of ['db:deploy', 'test:integration']) {
    const result = spawnSync('pnpm', [command], {
      cwd: root,
      env,
      stdio: 'inherit',
    });
    if (result.error) throw new Error('PNPM_COULD_NOT_START');
    if (result.status !== 0) {
      process.exitCode = result.status || 1;
      break;
    }
  }
} catch (error) {
  const code =
    typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)
      ? error.code
      : ['LOCAL_COMPOSE_DATABASE_REQUIRED', 'PNPM_COULD_NOT_START'].includes(
            error.message,
          )
        ? error.message
        : 'DATABASE_SETUP_FAILED';
  console.error(
    `Native verification could not start (${code}). Check local Docker services and .env, then retry in your normal terminal.`,
  );
  process.exitCode = 1;
} finally {
  await client?.end().catch(() => undefined);
}
