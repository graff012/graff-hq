import { jest } from '@jest/globals';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { WorkHttp, SourceError } from '../src/work/http.js';
import { GitHubWorkSource } from '../src/work/github.js';
import { OdooWorkSource } from '../src/work/odoo.js';
import { GoogleWorkSource } from '../src/work/google.js';
import { LocalWorkSource } from '../src/work/local.js';
import {
  googleAuthorization,
  googleStateMatches,
  GOOGLE_SCOPES,
  sealGoogleCredentials,
  openGoogleCredentials,
} from '../src/work/google-auth.js';
import { makeConfig } from './helpers.js';

const execute = promisify(execFile);
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
afterEach(() => jest.restoreAllMocks());

describe('bounded work HTTP requests', () => {
  test('refuses redirects and never includes provider bodies in errors', async () => {
    const mocked = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(response({ private: 'do not disclose' }, 401));
    const http = new WorkHttp(makeConfig());
    await expect(
      http.json('https://api.github.com/user'),
    ).rejects.toMatchObject({ status: 'unauthorized' });
    expect(mocked).toHaveBeenCalledWith(
      'https://api.github.com/user',
      expect.objectContaining({
        redirect: 'error',
        signal: expect.any(AbortSignal),
      }),
    );
  });
  test('limits decompressed response size', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('x'.repeat(1024 * 1024 + 1)));
    await expect(
      new WorkHttp(makeConfig()).json('https://api.github.com/user'),
    ).rejects.toBeInstanceOf(SourceError);
  });
  test('rate limits are explicit', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(response({}, 429));
    await expect(
      new WorkHttp(makeConfig()).json('https://api.github.com/user'),
    ).rejects.toMatchObject({ status: 'rate_limited' });
  });
});

describe('GitHub and Odoo allowlisted reads', () => {
  test('GitHub requests only configured repositories and excludes bodies', async () => {
    const config = makeConfig({
      GITHUB_TOKEN: 'test-github-token',
      GITHUB_REPOSITORIES: '["owner/project"]',
      GITHUB_USERNAME: 'owner',
    });
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      response([
        {
          number: 4,
          title: 'Review change',
          body: 'PRIVATE ISSUE BODY',
          updated_at: '2026-10-26T08:00:00Z',
          html_url: 'https://evil.invalid',
          pull_request: {},
        },
      ]),
    );
    const result = await new GitHubWorkSource(
      config,
      new WorkHttp(config),
    ).collect();
    expect(result.status).toBe('ready');
    expect(result.items[0]?.url).toBe(
      'https://github.com/owner/project/pull/4',
    );
    expect(JSON.stringify(result)).not.toContain('PRIVATE ISSUE BODY');
    const [url, options] = fetcher.mock.calls[0]!;
    expect(String(url)).toContain('/repos/owner/project/issues');
    expect(String(url)).toContain('assignee=owner');
    expect(options?.method).toBeUndefined();
  });
  test('malformed GitHub payloads are not reported as an empty healthy source', async () => {
    const config = makeConfig({
      GITHUB_TOKEN: 'test-github-token',
      GITHUB_REPOSITORIES: '["owner/project"]',
    });
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(response({ unexpected: true }));
    expect(
      (await new GitHubWorkSource(config, new WorkHttp(config)).collect())
        .status,
    ).toBe('unavailable');
  });
  test('Odoo JSON-2 uses only search_read on assigned tasks and activities', async () => {
    const config = makeConfig({
      ODOO_URL: 'https://odoo.example',
      ODOO_DATABASE: 'work',
      ODOO_USER_ID: '7',
      ODOO_API_KEY: 'private-odoo-fixture',
    });
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).includes('project.task')
          ? response([
              {
                id: 12,
                name: 'Check deployment',
                date_deadline: '2026-10-27 10:00:00',
                stage_id: [2, 'In progress'],
              },
            ])
          : response([
              {
                id: 9,
                summary: 'Call client',
                date_deadline: '2026-10-26',
                res_model: 'sale.order',
                res_id: 10,
              },
            ]),
      );
    const result = await new OdooWorkSource(
      config,
      new WorkHttp(config),
    ).collect();
    expect(result.items).toHaveLength(2);
    expect(result.items[0]?.when).toBe('2026-10-27T10:00:00.000Z');
    expect(result.status).toBe('ready');
    for (const [url, options] of fetcher.mock.calls) {
      expect(String(url)).toMatch(
        /\/json\/2\/(project\.task|mail\.activity)\/search_read$/,
      );
      const body = JSON.parse(String(options?.body)) as { domain: unknown[] };
      expect(JSON.stringify(body.domain)).toContain('7');
      expect(options?.headers).toEqual(
        expect.objectContaining({
          Authorization: 'bearer private-odoo-fixture',
        }),
      );
    }
    expect(JSON.stringify(result)).not.toContain('private-odoo-fixture');
  });
  test('legacy Odoo remains a fixed execute_kw search_read request', async () => {
    const config = makeConfig({
      ODOO_URL: 'http://localhost:8069',
      ODOO_DATABASE: 'work',
      ODOO_USER_ID: '7',
      ODOO_API_KEY: 'test-odoo-key',
      ODOO_API: 'jsonrpc',
    });
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => response({ result: [] }));
    expect(
      (await new OdooWorkSource(config, new WorkHttp(config)).collect()).status,
    ).toBe('ready');
    for (const [url, options] of fetcher.mock.calls) {
      expect(String(url)).toBe('http://localhost:8069/jsonrpc');
      const body = JSON.parse(String(options?.body)) as {
        params: { service: string; method: string; args: unknown[] };
      };
      expect(body.params.service).toBe('object');
      expect(body.params.method).toBe('execute_kw');
      expect(body.params.args[4]).toBe('search_read');
    }
  });
  test('multiple Odoo instances merge with distinct source IDs', async () => {
    const config = makeConfig({
      ODOO_INSTANCES: JSON.stringify([
        {
          name: 'Alpha',
          url: 'https://alpha.example',
          database: 'alpha',
          userId: 7,
          apiKey: 'alpha-secret-value',
        },
        {
          name: 'Beta',
          url: 'https://beta.example',
          database: 'beta',
          userId: 8,
          apiKey: 'beta-secret-value',
          api: 'jsonrpc',
        },
      ]),
    });
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const body = String(init?.body);
      const isTask =
        url.includes('/json/2/project.task') || body.includes('"project.task"');
      if (url.startsWith('https://alpha.example'))
        return isTask
          ? response([{ id: 1, name: 'Alpha task', stage_id: [1, 'Todo'] }])
          : response([]);
      return response({
        result: isTask
          ? [{ id: 2, name: 'Beta task', stage_id: [1, 'Done'] }]
          : [],
      });
    });
    const result = await new OdooWorkSource(
      config,
      new WorkHttp(config),
    ).collect();
    expect(result.status).toBe('ready');
    const ids = result.items.map((item) => item.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(result.items.map((item) => item.details)).toEqual([
      'Alpha: Assigned project task; Todo',
      'Beta: Assigned project task; Done',
    ]);
    expect(JSON.stringify(result)).not.toContain('alpha-secret-value');
    expect(JSON.stringify(result)).not.toContain('beta-secret-value');
  });
  test('one failing Odoo instance yields a partial snapshot', async () => {
    const config = makeConfig({
      ODOO_INSTANCES: JSON.stringify([
        {
          name: 'Alpha',
          url: 'https://alpha.example',
          database: 'alpha',
          userId: 7,
          apiKey: 'alpha-secret-value',
        },
        {
          name: 'Beta',
          url: 'https://beta.example',
          database: 'beta',
          userId: 8,
          apiKey: 'beta-secret-value',
        },
      ]),
    });
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('https://beta.example'))
        return response({ private: 'not disclosed' }, 401);
      return url.includes('/json/2/project.task')
        ? response([{ id: 1, name: 'Alpha task' }])
        : response([]);
    });
    const result = await new OdooWorkSource(
      config,
      new WorkHttp(config),
    ).collect();
    expect(result.status).toBe('partial');
    expect(result.items).toHaveLength(1);
    expect(result.message).toMatch(/Beta could not be fully read/);
    expect(JSON.stringify(result)).not.toContain('not disclosed');
  });
});

describe('Google reads and OAuth request integrity', () => {
  let directory: string;
  const tokenKey = 'ab'.repeat(32);
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'graff-google-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  test('PKCE and state bind a read-only desktop authorization request', () => {
    const auth = googleAuthorization(
      'test-client',
      'http://127.0.0.1:12345/callback',
    );
    const url = new URL(auth.url);
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(auth.verifier).digest('base64url'),
    );
    expect(url.searchParams.get('scope')?.split(' ').sort()).toEqual(
      Object.values(GOOGLE_SCOPES).sort(),
    );
    expect(googleStateMatches(auth.state, auth.state)).toBe(true);
    expect(googleStateMatches(auth.state, 'wrong')).toBe(false);
    expect(googleStateMatches(auth.state, null)).toBe(false);
  });
  test('Gmail exposes headers and canonical links without message bodies', async () => {
    const file = join(directory, 'google.json');
    await writeFile(
      file,
      sealGoogleCredentials(
        {
          refreshToken: 'private-refresh-fixture',
          scopes: Object.values(GOOGLE_SCOPES),
        },
        tokenKey,
      ),
      { mode: 0o600 },
    );
    const config = makeConfig({
      GOOGLE_CLIENT_ID: 'test-client',
      GOOGLE_CLIENT_SECRET: 'private-client-fixture',
      GOOGLE_TOKEN_KEY: tokenKey,
      GOOGLE_CREDENTIALS_PATH: file,
    });
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = new URL(String(input));
        if (url.hostname === 'oauth2.googleapis.com')
          return response({
            access_token: 'private-access-fixture',
            expires_in: 3600,
          });
        if (url.pathname.endsWith('/messages'))
          return response({ messages: [{ id: 'abc123' }] });
        return response({
          id: 'abc123',
          internalDate: '1793000000000',
          payload: {
            headers: [
              { name: 'Subject', value: 'Review the report' },
              { name: 'From', value: 'Client <client@example.invalid>' },
            ],
            body: { data: 'PRIVATE EMAIL BODY' },
          },
        });
      });
    const result = await new GoogleWorkSource(
      config,
      new WorkHttp(config),
    ).gmail();
    expect(result.status).toBe('ready');
    expect(result.items[0]?.title).toBe('Review the report');
    expect(JSON.stringify(result)).not.toContain('PRIVATE EMAIL BODY');
    expect(JSON.stringify(result)).not.toContain('private-access-fixture');
    const metadataCall = fetcher.mock.calls.find(([input]) =>
      String(input).includes('/messages/abc123'),
    )!;
    expect(new URL(String(metadataCall[0])).searchParams.get('format')).toBe(
      'metadata',
    );
    for (const [input, options] of fetcher.mock.calls)
      if (new URL(String(input)).hostname !== 'oauth2.googleapis.com')
        expect(options?.method).toBeUndefined();
  });
  test('missing scopes and broadly readable token files require setup', async () => {
    const file = join(directory, 'google.json');
    await writeFile(
      file,
      sealGoogleCredentials({ refreshToken: 'private', scopes: [] }, tokenKey),
      { mode: 0o644 },
    );
    const config = makeConfig({
      GOOGLE_CLIENT_ID: 'test-client',
      GOOGLE_CLIENT_SECRET: 'test-secret',
      GOOGLE_TOKEN_KEY: tokenKey,
      GOOGLE_CREDENTIALS_PATH: file,
    });
    const google = new GoogleWorkSource(config, new WorkHttp(config));
    expect(await google.configured('gmail')).toBe(false);
    expect((await google.gmail()).status).toBe('setup_needed');
  });
  test('OAuth refresh credentials are authenticated and encrypted at rest', () => {
    const sealed = sealGoogleCredentials(
      { refreshToken: 'private-refresh-fixture', scopes: [] },
      tokenKey,
    );
    expect(sealed).not.toContain('private-refresh-fixture');
    expect(openGoogleCredentials(sealed, tokenKey)).toEqual({
      refreshToken: 'private-refresh-fixture',
      scopes: [],
    });
    expect(() => openGoogleCredentials(sealed, 'cd'.repeat(32))).toThrow(
      'GOOGLE_CREDENTIAL_DECRYPT_FAILED',
    );
    const tampered = JSON.parse(sealed) as { ciphertext: string };
    tampered.ciphertext = 'AAAA';
    expect(() =>
      openGoogleCredentials(JSON.stringify(tampered), tokenKey),
    ).toThrow('GOOGLE_CREDENTIAL_DECRYPT_FAILED');
  });
  test('Calendar returns bounded event metadata and rejects non-Google links', async () => {
    const file = join(directory, 'calendar.json');
    await writeFile(
      file,
      sealGoogleCredentials(
        { refreshToken: 'test-refresh', scopes: Object.values(GOOGLE_SCOPES) },
        tokenKey,
      ),
      { mode: 0o600 },
    );
    const config = makeConfig({
      GOOGLE_CLIENT_ID: 'test-client',
      GOOGLE_CLIENT_SECRET: 'test-secret',
      GOOGLE_TOKEN_KEY: tokenKey,
      GOOGLE_CREDENTIALS_PATH: file,
    });
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).includes('oauth2.googleapis.com')
        ? response({ access_token: 'test-access', expires_in: 3600 })
        : response({
            items: [
              {
                id: 'event1',
                summary: 'Work review',
                description: 'PRIVATE DESCRIPTION',
                attendees: [{ email: 'private@example.invalid' }],
                start: { dateTime: '2026-10-26T09:00:00+05:00' },
                end: { dateTime: '2026-10-26T10:00:00+05:00' },
                htmlLink: 'https://evil.invalid',
              },
            ],
          }),
    );
    const result = await new GoogleWorkSource(
      config,
      new WorkHttp(config),
    ).calendar();
    expect(result.status).toBe('ready');
    expect(result.items[0]?.url).toBeNull();
    expect(JSON.stringify(result)).not.toContain('PRIVATE DESCRIPTION');
    expect(JSON.stringify(result)).not.toContain('private@example.invalid');
  });
});

describe('local repository reads', () => {
  test('reports metadata without reading code or changing the worktree', async () => {
    const path = await mkdtemp(join(tmpdir(), 'graff-repo-'));
    try {
      await execute('git', ['init', path]);
      await writeFile(join(path, 'private.txt'), 'PRIVATE_FILE_CONTENT');
      const source = new LocalWorkSource(
        makeConfig({ WORK_LOCAL_REPOS: JSON.stringify([path]) }),
      );
      const result = await source.collect();
      expect(result.status).toBe('ready');
      expect(result.items[0]?.details).toContain('1 untracked');
      expect(JSON.stringify(result)).not.toContain('PRIVATE_FILE_CONTENT');
      const status = await execute('git', [
        '-C',
        path,
        'status',
        '--porcelain',
      ]);
      expect(status.stdout).toContain('?? private.txt');
    } finally {
      await rm(path, { recursive: true, force: true });
    }
  });
  test('rejects a child directory that would expand access to its parent repository', async () => {
    const path = await mkdtemp(join(tmpdir(), 'graff-repo-'));
    try {
      await execute('git', ['init', path]);
      const { mkdir } = await import('node:fs/promises');
      await mkdir(join(path, 'child'));
      const result = await new LocalWorkSource(
        makeConfig({ WORK_LOCAL_REPOS: JSON.stringify([join(path, 'child')]) }),
      ).collect();
      expect(result.status).toBe('unavailable');
    } finally {
      await rm(path, { recursive: true, force: true });
    }
  });
});
