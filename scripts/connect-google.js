import { readFile, mkdir, writeFile, rename, chmod } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, URL, URLSearchParams } from 'node:url';
import { setTimeout, clearTimeout } from 'node:timers';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import console from 'node:console';
import { parse } from 'dotenv';
import {
  googleAuthorization,
  googleStateMatches,
  GOOGLE_SCOPES,
  sealGoogleCredentials,
} from '../dist/src/work/google-auth.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let server;
let timer;
try {
  const settings = parse(await readFile(resolve(root, '.env'), 'utf8'));
  if (!settings.GOOGLE_CLIENT_ID || !settings.GOOGLE_CLIENT_SECRET)
    throw new Error('GOOGLE_CLIENT_CREDENTIALS_REQUIRED');
  const credentialPath = resolve(
    root,
    settings.GOOGLE_CREDENTIALS_PATH || 'data/credentials/google.json',
  );
  let authorization;
  let redirectUri;
  let consumed = false;
  let expired = false;
  let complete;
  let fail;
  const finished = new Promise((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });
  server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Connection', 'close');
    if (!redirectUri || request.headers.host !== new URL(redirectUri).host) {
      response.writeHead(400).end('Invalid callback host.');
      return;
    }
    let url;
    try {
      url = new URL(request.url || '/', redirectUri);
    } catch {
      response.writeHead(400).end('Invalid callback URL.');
      return;
    }
    if (request.method !== 'GET' || url.pathname !== '/callback') {
      response.writeHead(404).end('Not found');
      return;
    }
    if (
      !authorization ||
      expired ||
      !googleStateMatches(authorization.state, url.searchParams.get('state')) ||
      consumed
    ) {
      response.writeHead(400).end('Invalid or expired authorization state.');
      return;
    }
    const code = url.searchParams.get('code');
    if (!code || code.length > 8192 || url.searchParams.has('error')) {
      response.writeHead(400).end('Google sign-in was not completed.');
      fail(new Error('GOOGLE_CONSENT_NOT_COMPLETED'));
      return;
    }
    consumed = true;
    try {
      const result = await globalThis.fetch(
        'https://oauth2.googleapis.com/token',
        {
          method: 'POST',
          redirect: 'error',
          signal: globalThis.AbortSignal.timeout(15000),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: settings.GOOGLE_CLIENT_ID,
            client_secret: settings.GOOGLE_CLIENT_SECRET,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
            code_verifier: authorization.verifier,
          }),
        },
      );
      if (!result.ok) throw new Error('GOOGLE_TOKEN_EXCHANGE_REJECTED');
      const tokens = await result.json();
      if (expired) throw new Error('GOOGLE_SIGN_IN_TIMEOUT');
      if (typeof tokens.refresh_token !== 'string' || !tokens.refresh_token)
        throw new Error('GOOGLE_REFRESH_TOKEN_MISSING');
      const scopes =
        typeof tokens.scope === 'string'
          ? tokens.scope.split(' ').filter(Boolean)
          : [];
      if (!Object.values(GOOGLE_SCOPES).some((scope) => scopes.includes(scope)))
        throw new Error('GOOGLE_READ_SCOPES_MISSING');
      const envPath = resolve(root, '.env');
      const currentText = await readFile(envPath, 'utf8');
      const current = parse(currentText);
      if (
        current.GOOGLE_CLIENT_ID !== settings.GOOGLE_CLIENT_ID ||
        current.GOOGLE_CLIENT_SECRET !== settings.GOOGLE_CLIENT_SECRET
      )
        throw new Error('GOOGLE_SETTINGS_CHANGED_DURING_SIGN_IN');
      const encryptionKey =
        current.GOOGLE_TOKEN_KEY || randomBytes(32).toString('hex');
      const sealed = sealGoogleCredentials(
        {
          refreshToken: tokens.refresh_token,
          scopes,
          connectedAt: new Date().toISOString(),
        },
        encryptionKey,
      );
      if (!current.GOOGLE_TOKEN_KEY) {
        const line = `GOOGLE_TOKEN_KEY=${encryptionKey}`;
        const updated = /^GOOGLE_TOKEN_KEY=.*$/m.test(currentText)
          ? currentText.replace(/^GOOGLE_TOKEN_KEY=.*$/m, () => line)
          : currentText.trimEnd() + '\n' + line + '\n';
        const temporaryEnv = `${envPath}.${process.pid}.tmp`;
        await writeFile(temporaryEnv, updated, { mode: 0o600, flag: 'wx' });
        await rename(temporaryEnv, envPath);
        await chmod(envPath, 0o600);
      }
      await mkdir(dirname(credentialPath), { recursive: true, mode: 0o700 });
      const temporary = `${credentialPath}.${process.pid}.tmp`;
      await writeFile(temporary, sealed + '\n', { mode: 0o600, flag: 'wx' });
      await rename(temporary, credentialPath);
      await chmod(credentialPath, 0o600);
      response
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(
          '<!doctype html><title>GRAFF HQ connected</title><p>Google sign-in completed. You can close this window.</p>',
        );
      complete(scopes);
    } catch (error) {
      response
        .writeHead(502)
        .end(
          'Google connection failed. Check the terminal for a safe error code.',
        );
      fail(error);
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('GOOGLE_CALLBACK_UNAVAILABLE');
  redirectUri = `http://127.0.0.1:${address.port}/callback`;
  authorization = googleAuthorization(settings.GOOGLE_CLIENT_ID, redirectUri);
  timer = setTimeout(() => {
    expired = true;
    fail(new Error('GOOGLE_SIGN_IN_TIMEOUT'));
  }, 180000);
  console.log(
    'Open this URL in your browser and sign in to the account GRAFF HQ should read:',
  );
  console.log(authorization.url);
  const browser = spawn('xdg-open', [authorization.url], { stdio: 'ignore' });
  browser.on('error', () => {});
  browser.unref();
  const granted = await finished;
  console.log(
    `Google access saved privately. Gmail metadata: ${granted.includes(GOOGLE_SCOPES.gmail) ? 'granted' : 'not granted'}; Calendar reads: ${granted.includes(GOOGLE_SCOPES.calendar) ? 'granted' : 'not granted'}.`,
  );
  console.log('Restart GRAFF HQ, then send /connections and /work.');
} catch (error) {
  const code =
    typeof error.message === 'string' && /^[A-Z0-9_]{1,80}$/.test(error.message)
      ? error.message
      : 'GOOGLE_SETUP_FAILED';
  console.error(
    `Google setup did not complete (${code}). No credentials were printed.`,
  );
  process.exitCode = 1;
} finally {
  if (timer) clearTimeout(timer);
  server?.close();
}
