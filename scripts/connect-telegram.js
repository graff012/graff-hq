import { readFile, mkdir, writeFile, rename, chmod } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import process from 'node:process';
import console from 'node:console';
import { parse } from 'dotenv';
import { Logger, TelegramClient, sessions } from 'teleproto';
import {
  sealMtprotoSession,
  validateMtprotoSessionPath,
} from '../dist/src/research/mtproto-auth.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
});
let client;

try {
  const envPath = resolve(root, '.env');
  const envText = await readFile(envPath, 'utf8');
  const settings = parse(envText);
  const apiId = Number(settings.MTPROTO_API_ID ?? 0);
  const apiHash = (settings.MTPROTO_API_HASH ?? '').trim();
  if (!Number.isInteger(apiId) || apiId <= 0 || !apiHash) {
    console.error(
      'Missing MTPROTO_API_ID or MTPROTO_API_HASH in .env. Obtain them from https://core.telegram.org/api/obtaining_api_id and set both before running pnpm tg:connect.',
    );
    throw new Error('MTPROTO_API_CREDENTIALS_REQUIRED');
  }

  const rawSessionPath =
    (settings.MTPROTO_SESSION_PATH ?? '').trim() ||
    'data/credentials/mtproto.json';
  validateMtprotoSessionPath(rawSessionPath);
  const sessionPath = resolve(root, rawSessionPath);

  const silentLogger = new Logger();
  silentLogger.setLevel('none');
  silentLogger.handler = () => {};

  client = new TelegramClient(new sessions.StringSession(''), apiId, apiHash, {
    connectionRetries: 2,
    autoReconnect: false,
    catchUp: false,
    baseLogger: silentLogger,
  });

  await client.start({
    phoneNumber: async () =>
      (
        await rl.question(
          'Telegram phone number (international format, e.g. +998...): ',
        )
      ).trim(),
    phoneCode: async () => (await rl.question('Telegram login code: ')).trim(),
    password: async () =>
      (
        await rl.question('Telegram 2FA password (leave blank if none): ')
      ).trim(),
    onError: (err) => {
      const code =
        err && typeof err === 'object' && 'errorMessage' in err
          ? String(err.errorMessage)
          : 'MTPROTO_AUTH_RETRY';
      console.error(`Authorization step reported (${code}).`);
    },
  });

  const sessionString = client.session.save();
  if (typeof sessionString !== 'string' || !sessionString.trim()) {
    throw new Error('MTPROTO_SESSION_EMPTY');
  }

  await client.disconnect().catch(() => undefined);
  client = undefined;

  const currentText = await readFile(envPath, 'utf8');
  const current = parse(currentText);
  if (
    Number(current.MTPROTO_API_ID ?? 0) !== apiId ||
    (current.MTPROTO_API_HASH ?? '').trim() !== apiHash
  ) {
    throw new Error('MTPROTO_SETTINGS_CHANGED_DURING_SIGN_IN');
  }

  const encryptionKey =
    (current.MTPROTO_SESSION_KEY ?? '').trim() ||
    randomBytes(32).toString('hex');
  const sealed = sealMtprotoSession(
    {
      sessionString,
      apiId,
      connectedAt: new Date().toISOString(),
    },
    encryptionKey,
  );

  if (!(current.MTPROTO_SESSION_KEY ?? '').trim()) {
    const line = `MTPROTO_SESSION_KEY=${encryptionKey}`;
    const updated = /^MTPROTO_SESSION_KEY=.*$/m.test(currentText)
      ? currentText.replace(/^MTPROTO_SESSION_KEY=.*$/m, () => line)
      : currentText.trimEnd() + '\n' + line + '\n';
    const temporaryEnv = `${envPath}.${process.pid}.tmp`;
    await writeFile(temporaryEnv, updated, { mode: 0o600, flag: 'wx' });
    await rename(temporaryEnv, envPath);
    await chmod(envPath, 0o600);
  }

  await mkdir(dirname(sessionPath), { recursive: true, mode: 0o700 });
  const temporarySession = `${sessionPath}.${process.pid}.tmp`;
  await writeFile(temporarySession, sealed + '\n', {
    mode: 0o600,
    flag: 'wx',
  });
  await rename(temporarySession, sessionPath);
  await chmod(sessionPath, 0o600);

  console.log(
    'Telegram MTProto user session encrypted and saved privately. No session secrets were printed.',
  );
  console.log(
    'Set MTPROTO_ENABLED=true and MTPROTO_CHANNELS=["channel_name"] in .env, then restart GRAFF HQ and run /channels.',
  );
} catch (error) {
  const code =
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string' &&
    /^[A-Z0-9_]{1,80}$/.test(error.message)
      ? error.message
      : 'MTPROTO_SETUP_FAILED';
  console.error(
    `MTProto setup did not complete (${code}). No credentials were printed.`,
  );
  process.exitCode = 1;
} finally {
  rl.close();
  await client?.disconnect().catch(() => undefined);
}
