import { jest } from '@jest/globals';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { Authorization } from '../src/auth/auth.js';
import { parseHhAlertEmail } from '../src/career/hh-alert-parse.js';
import { HhAlertService } from '../src/career/hh-alerts.js';
import {
  decodeForwardedHh,
  encodeForwardedHh,
} from '../src/career/hh-forwarded.js';
import type { MessageOrigin } from 'grammy/types';
import type { Prisma } from '../src/generated/prisma/client.js';
import { GoogleWorkSource } from '../src/work/google.js';
import { WorkHttp } from '../src/work/http.js';
import {
  GOOGLE_SCOPES,
  sealGoogleCredentials,
} from '../src/work/google-auth.js';
import { JsonLogger } from '../src/common/logger.js';
import type { Database } from '../src/database/database.js';
import { makeConfig } from './helpers.js';

const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

function gmailMessage(html: string, id = 'message-1') {
  return {
    id,
    payload: {
      mimeType: 'text/html',
      body: {
        data: Buffer.from(html, 'utf8')
          .toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, ''),
      },
    },
  };
}

class FakeDatabase {
  readonly users = [
    { id: 'owner-id', telegramId: '123456789', active: true },
    { id: 'other-id', telegramId: '987654321', active: true },
  ];
  readonly seen = new Map<string, Record<string, unknown>>();
  readonly vacancies = new Map<string, Record<string, unknown>>();
  readonly outbound: Record<string, unknown>[] = [];
  readonly $executeRaw = async () => 1;
  readonly $transaction = async <T>(
    callback: (tx: FakeDatabase) => Promise<T>,
  ): Promise<T> => callback(this);
  readonly user = {
    findUnique: async ({
      where,
    }: {
      where: { id?: string; telegramId?: string };
    }) =>
      this.users.find((user) =>
        where.id ? user.id === where.id : user.telegramId === where.telegramId,
      ) ?? null,
    findUniqueOrThrow: async ({
      where,
    }: {
      where: { id?: string; telegramId?: string };
    }) => {
      const found = await this.user.findUnique({ where });
      if (!found) throw new Error('USER_NOT_FOUND');
      return found;
    },
  };
  readonly hhAlertMessage = {
    findUnique: async ({
      where,
    }: {
      where: { ownerId_gmailId: { ownerId: string; gmailId: string } };
    }) =>
      this.seen.get(
        `${where.ownerId_gmailId.ownerId}:${where.ownerId_gmailId.gmailId}`,
      ) ?? null,
    createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
      let count = 0;
      for (const item of data) {
        const key = `${item.ownerId}:${item.gmailId}`;
        if (this.seen.has(key)) continue;
        this.seen.set(key, {
          id: randomUUID(),
          ...item,
          processedAt: new Date(),
        });
        count += 1;
      }
      return { count };
    },
  };
  readonly hhAlertVacancy = {
    createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
      let count = 0;
      for (const item of data) {
        const key = `${item.ownerId}:${item.vacancyId}`;
        if (this.vacancies.has(key)) continue;
        this.vacancies.set(key, {
          id: randomUUID(),
          notifiedAt: null,
          ...item,
          foundAt: new Date(),
        });
        count += 1;
      }
      return { count };
    },
    findFirst: async ({ where }: { where: { ownerId: string } }) =>
      [...this.vacancies.values()].find(
        (row) => row.ownerId === where.ownerId,
      ) ?? null,
    findMany: async ({
      where,
      take,
    }: {
      where: {
        ownerId: string;
        notifiedAt?: null;
        vacancyId?: string;
        title?: { contains: string; mode: 'insensitive' };
      };
      take: number;
    }) =>
      [...this.vacancies.values()]
        .filter(
          (row) =>
            row.ownerId === where.ownerId &&
            (!('notifiedAt' in where) || row.notifiedAt === where.notifiedAt) &&
            (!where.vacancyId || row.vacancyId === where.vacancyId) &&
            (!where.title ||
              String(row.title)
                .toLowerCase()
                .includes(where.title.contains.toLowerCase())),
        )
        .slice(0, take),
    updateMany: async ({
      where,
      data,
    }: {
      where: { id: { in: string[] } };
      data: Record<string, unknown>;
    }) => {
      let count = 0;
      for (const row of this.vacancies.values())
        if (where.id.in.includes(String(row.id))) {
          Object.assign(row, data);
          count += 1;
        }
      return { count };
    },
  };
  readonly outboundMessage = {
    findUnique: async ({ where }: { where: { operationKey: string } }) =>
      this.outbound.find((row) => row.operationKey === where.operationKey) ??
      null,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      this.outbound.push(data);
      return data;
    },
  };
}

describe('HH alert ingestion', () => {
  test('parses HH vacancy links from alert HTML and ignores foreign links', () => {
    const parsed = parseHhAlertEmail(
      gmailMessage(`
        <a href="https://hh.ru/vacancy/123?from=email">Backend &amp; Odoo</a>
        <a href="https://tashkent.hh.uz/vacancy/456/">QA Engineer</a>
        <a href="https://evil.example/vacancy/999">Ignore me</a>
        <a href="https://click.hh.ru/redirect?url=https%3A%2F%2Fhh.uz%2Fvacancy%2F789">Tracked role</a>
        <a href="https://hh.ru/vacancy/123">Duplicate</a>
      `),
    );
    expect(parsed?.vacancies).toEqual([
      {
        vacancyId: '123',
        title: 'Backend & Odoo',
        url: 'https://hh.ru/vacancy/123',
      },
      {
        vacancyId: '456',
        title: 'QA Engineer',
        url: 'https://hh.uz/vacancy/456',
      },
      {
        vacancyId: '789',
        title: 'Tracked role',
        url: 'https://hh.uz/vacancy/789',
      },
    ]);
    expect(parseHhAlertEmail({ id: 'bad id', payload: {} })).toBeNull();
  });

  test('scan stores once, queues one digest, skips already-seen mail, and enforces work owner', async () => {
    const fake = new FakeDatabase();
    const google = {
      configured: jest.fn(async () => true),
      gmailMessages: jest.fn(async () => [
        gmailMessage(
          '<a href="https://hh.ru/vacancy/111">Odoo developer</a><a href="https://hh.ru/vacancy/222">TypeScript developer</a>',
        ),
      ]),
    } as unknown as GoogleWorkSource;
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789,987654321',
      TELEGRAM_BOT_TOKEN: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      WORK_OWNER_TELEGRAM_ID: '123456789',
      HH_ALERTS_ENABLED: 'true',
      HH_ALERT_QUERY: 'from:(hh.ru)',
      GOOGLE_CLIENT_ID: 'client',
      GOOGLE_CLIENT_SECRET: 'secret',
      GOOGLE_TOKEN_KEY: 'ab'.repeat(32),
    });
    const service = new HhAlertService(
      config,
      fake as unknown as Database,
      new Authorization(config),
      google,
      new JsonLogger(),
    );
    await expect(service.scan('other-id')).rejects.toMatchObject({
      code: 'WORK_OWNER_REQUIRED',
    });
    await expect(service.status('other-id')).rejects.toMatchObject({
      code: 'WORK_OWNER_REQUIRED',
    });
    await expect(service.scan('owner-id')).resolves.toContain('Queued 2');
    expect(fake.outbound).toHaveLength(1);
    expect(fake.outbound[0]?.text).toContain('https://hh.ru/vacancy/111');
    await expect(service.scan()).resolves.toContain('no new vacancies');
    expect(fake.outbound).toHaveLength(1);
    await expect(service.status('owner-id')).resolves.toContain(
      'HH email alerts are enabled',
    );
    await expect(service.list('owner-id')).resolves.toContain('Odoo developer');
    await expect(service.find('owner-id', 'TypeScript')).resolves.toContain(
      'TypeScript developer',
    );
    await expect(service.find('owner-id', 'Rust')).resolves.toContain(
      'No stored HH vacancies match',
    );
  });

  test('forwards only @hh_rabota_bot messages and stores their vacancies transactionally', async () => {
    const userOrigin = {
      type: 'user' as const,
      date: 1700000000,
      sender_user: {
        id: 1,
        is_bot: true,
        first_name: 'HH',
        username: 'hh_rabota_bot',
      },
    };
    const encoded = encodeForwardedHh(
      userOrigin as unknown as MessageOrigin,
      'Backend Engineer\nhttps://hh.uz/vacancy/333\nQA Engineer\nhttps://hh.uz/vacancy/444',
      [],
    );
    expect(encoded).not.toBeNull();
    const decoded = decodeForwardedHh(encoded!);
    expect(decoded?.urls).toEqual([]);
    const other = encodeForwardedHh(
      {
        ...userOrigin,
        sender_user: { ...userOrigin.sender_user, username: 'other_bot' },
      } as unknown as MessageOrigin,
      'https://hh.uz/vacancy/333',
      [],
    );
    expect(other).toBeNull();

    const fake = new FakeDatabase();
    const google = {
      configured: jest.fn(async () => true),
      gmailMessages: jest.fn(async () => []),
    } as unknown as GoogleWorkSource;
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789',
      HH_ALERTS_ENABLED: 'true',
      GOOGLE_CLIENT_ID: 'client',
      GOOGLE_CLIENT_SECRET: 'secret',
      GOOGLE_TOKEN_KEY: 'ab'.repeat(32),
    });
    const service = new HhAlertService(
      config,
      fake as unknown as Database,
      new Authorization(config),
      google,
      new JsonLogger(),
    );
    const tx = fake as unknown as Prisma.TransactionClient;
    await expect(
      service.addForwarded(tx, 'owner-id', decoded!),
    ).resolves.toContain('2 vacancy link(s), 2 new');
    await expect(
      service.addForwarded(tx, 'owner-id', decoded!),
    ).resolves.toContain('2 vacancy link(s), 0 new');
    await expect(service.find('owner-id', 'QA')).resolves.toContain(
      'QA Engineer',
    );
  });

  test('Gmail search uses the readonly scope and full message format', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'graff-hh-alert-'));
    try {
      const key = 'ab'.repeat(32);
      const file = join(directory, 'google.json');
      await writeFile(
        file,
        sealGoogleCredentials(
          {
            refreshToken: 'refresh-fixture',
            scopes: [GOOGLE_SCOPES.gmailRead],
          },
          key,
        ),
        { mode: 0o600 },
      );
      const config = makeConfig({
        GOOGLE_CLIENT_ID: 'client',
        GOOGLE_CLIENT_SECRET: 'secret',
        GOOGLE_TOKEN_KEY: key,
        GOOGLE_CREDENTIALS_PATH: file,
      });
      const fetcher = jest
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://oauth2.googleapis.com/token')
            return response({ access_token: 'access-token', expires_in: 3600 });
          if (url.includes(`/messages/${'m1'}`))
            return response({ id: 'm1', payload: {} });
          return response({ messages: [{ id: 'm1' }] });
        });
      const source = new GoogleWorkSource(config, new WorkHttp(config));
      await expect(
        source.gmailMessages('from:(hh.ru)', 5),
      ).resolves.toHaveLength(1);
      const listCall = fetcher.mock.calls.find(([input]) =>
        String(input).includes('/messages?'),
      );
      expect(listCall).toBeDefined();
      expect(String(listCall![0])).toContain('q=from%3A%28hh.ru%29');
      expect(String(listCall![0])).toContain('maxResults=5');
      expect(listCall![1]?.headers).toEqual(
        expect.objectContaining({
          Authorization: 'Bearer access-token',
        }),
      );
      const messageCall = fetcher.mock.calls.find(([input]) =>
        String(input).includes(`/messages/${'m1'}`),
      );
      expect(String(messageCall![0])).toContain('format=full');
    } finally {
      jest.restoreAllMocks();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
