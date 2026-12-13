import 'reflect-metadata';
import { jest } from '@jest/globals';
import type { Prisma } from '../src/generated/prisma/client.js';
import type { Database } from '../src/database/database.js';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';
import type { GoogleWorkSource } from '../src/work/google.js';
import { Authorization } from '../src/auth/auth.js';
import { HhAlertService } from '../src/career/hh-alerts.js';
import { JsonLogger } from '../src/common/logger.js';
import { TaskService } from '../src/tasks/tasks.js';
import { NoteService } from '../src/notes/notes.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { Inbox } from '../src/telegram/inbox.js';
import { Outbox } from '../src/telegram/outbox.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

function gmailMessage(html: string, id = 'hh-msg-1') {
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

describe('HH email alerts and @hh_rabota_bot forwarding (embedded PostgreSQL)', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;

  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });

  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "OutboundMessage", "TelegramUpdate", "ExecutionRecord", "HhAlertMessage", "HhAlertVacancy", "User" CASCADE',
    );
  });

  afterAll(async () => {
    await embedded.close();
  });

  function baseConfig(overrides: NodeJS.ProcessEnv = {}) {
    return makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789,987654321',
      TELEGRAM_BOT_TOKEN: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      WORK_OWNER_TELEGRAM_ID: '123456789',
      HH_ALERTS_ENABLED: 'true',
      HH_ALERT_QUERY: 'from:(hh.ru OR hh.uz) newer_than:2d',
      GOOGLE_CLIENT_ID: 'client',
      GOOGLE_CLIENT_SECRET: 'secret',
      GOOGLE_TOKEN_KEY: 'ab'.repeat(32),
      ...overrides,
    });
  }

  test('scan fetches outside transactions, commits vacancies/messages/outbox atomically, and deduplicates replays', async () => {
    let depth = 0;
    const db = new Proxy(embedded.db, {
      get(target, property) {
        if (property === '$transaction')
          return async (
            callback: (tx: Prisma.TransactionClient) => Promise<unknown>,
          ) => {
            depth++;
            try {
              return await target.$transaction(callback);
            } finally {
              depth--;
            }
          };
        const value: unknown = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as Database;

    const owner = await embedded.db.user.create({
      data: { telegramId: '123456789' },
    });
    const config = baseConfig();
    const auth = new Authorization(config);
    const gmailMessages = jest.fn(async () => {
      expect(depth).toBe(0);
      return [
        gmailMessage(
          `
            <a href="https://hh.ru/vacancy/101?from=email">Odoo Backend Developer</a>
            <a href="https://tashkent.hh.uz/vacancy/202">TypeScript Engineer</a>
            <a href="https://evil.example/vacancy/999">Malicious Link</a>
            <a href="https://hh.ru/vacancy/101">Duplicate</a>
          `,
          'gmail-1',
        ),
      ];
    });
    const google = {
      configured: jest.fn(async () => true),
      gmailMessages,
    } as unknown as GoogleWorkSource;
    const service = new HhAlertService(
      config,
      db,
      auth,
      google,
      new JsonLogger(),
    );

    const first = await service.scan(owner.id);
    expect(first).toContain('Queued 2 new HH vacancy notification(s)');
    expect(await embedded.db.hhAlertMessage.count()).toBe(1);
    expect(await embedded.db.hhAlertVacancy.count()).toBe(2);
    const vacancies = await embedded.db.hhAlertVacancy.findMany({
      where: { ownerId: owner.id },
    });
    expect(vacancies.every((row) => row.notifiedAt !== null)).toBe(true);
    const outbound = await embedded.db.outboundMessage.findMany();
    expect(outbound).toHaveLength(1);
    expect(outbound[0]?.operationKey).toMatch(/^hh-alert:/);
    expect(outbound[0]?.text).toContain('https://hh.ru/vacancy/101');
    expect(outbound[0]?.text).toContain('https://hh.uz/vacancy/202');
    expect(outbound[0]?.text).not.toContain('evil.example');

    // Replay of the same email must not duplicate vacancies or outbound digests.
    const second = await service.scan();
    expect(second).toContain('no new vacancies');
    expect(await embedded.db.hhAlertMessage.count()).toBe(1);
    expect(await embedded.db.hhAlertVacancy.count()).toBe(2);
    expect(await embedded.db.outboundMessage.count()).toBe(1);

    // Search by title and numeric vacancy ID.
    expect(await service.find(owner.id, 'Odoo')).toContain(
      'Odoo Backend Developer',
    );
    expect(await service.find(owner.id, '202')).toContain(
      'TypeScript Engineer',
    );
    expect(await service.status(owner.id)).toContain(
      'HH email alerts are enabled',
    );
  });

  test('enforces owner isolation, work-owner boundary, and delivery-time outbox rechecks', async () => {
    const workOwner = await embedded.db.user.create({
      data: { telegramId: '123456789' },
    });
    const otherUser = await embedded.db.user.create({
      data: { telegramId: '987654321' },
    });
    const config = baseConfig();
    const auth = new Authorization(config);
    const gmailMessages = jest.fn(async () => [
      gmailMessage('<a href="https://hh.uz/vacancy/555">Platform Engineer</a>'),
    ]);
    const google = {
      configured: jest.fn(async () => true),
      gmailMessages,
    } as unknown as GoogleWorkSource;
    const hhAlerts = new HhAlertService(
      config,
      embedded.db,
      auth,
      google,
      new JsonLogger(),
    );
    const tasks = new TaskService(auth);
    const inbox = new Inbox(embedded.db, auth, config);
    const dispatcher = new Dispatcher(
      embedded.db,
      auth,
      tasks,
      {
        prepare: async () => ({ kind: 'reply', text: 'noop' }),
      } as unknown as Orchestrator,
      inbox,
      new JsonLogger(),
      new ActionExecutor(
        tasks,
        new NoteService(auth),
        new ReminderService(auth, config, embedded.db),
      ),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      hhAlerts,
    );

    // Other allowlisted user cannot scan or inspect work-owner HH alert status.
    for (const [id, text] of [
      [1, '/hhalerts scan'],
      [2, '/hhalerts status'],
    ] as const) {
      await inbox.ingest('123456', [
        {
          update_id: id,
          message: {
            message_id: id,
            date: Math.floor(Date.now() / 1000),
            from: { id: 987654321, is_bot: false, first_name: 'Other' },
            chat: { id: 987654321, type: 'private', first_name: 'Other' },
            text,
          },
        },
      ]);
      await dispatcher.process((await inbox.claim('123456'))!);
      const reply = await embedded.db.outboundMessage.findUniqueOrThrow({
        where: { operationKey: `123456:${id}:reply:0` },
      });
      expect(reply.text).toContain('private to the configured work owner');
    }
    expect(gmailMessages).not.toHaveBeenCalled();

    // Work owner scans and queues one digest.
    await expect(hhAlerts.scan(workOwner.id)).resolves.toContain('Queued 1');
    // Other user cannot list or search work owner's stored vacancies.
    expect(await hhAlerts.list(otherUser.id)).toContain(
      'No HH alert vacancies stored yet',
    );
    expect(await hhAlerts.find(otherUser.id, 'Platform')).toContain(
      'No stored HH vacancies match',
    );

    // Delivery-time outbox check blocks digest if HH_ALERTS_ENABLED is turned off.
    const disabledConfig = baseConfig({ HH_ALERTS_ENABLED: 'false' });
    const outbox = new Outbox(
      embedded.db,
      new Authorization(disabledConfig),
      new JsonLogger(),
      disabledConfig,
    );
    // Clear the two earlier command replies so only the hh-alert digest is pending.
    await embedded.db.outboundMessage.updateMany({
      where: { operationKey: { startsWith: '123456:' } },
      data: { status: 'SUCCEEDED' },
    });
    let sent = false;
    await outbox.deliverOne('123456', async () => {
      sent = true;
    });
    expect(sent).toBe(false);
    const blocked = await embedded.db.outboundMessage.findFirstOrThrow({
      where: { operationKey: { startsWith: 'hh-alert:' } },
    });
    expect(blocked.status).toBe('FAILED');
    expect(blocked.errorCode).toBe('DELIVERY_REJECTED');

    // Also blocks delivery if WORK_OWNER_TELEGRAM_ID changes before sending.
    await embedded.db.outboundMessage.update({
      where: { id: blocked.id },
      data: { status: 'PENDING', nextAttemptAt: new Date(0) },
    });
    const reassignedConfig = baseConfig({
      WORK_OWNER_TELEGRAM_ID: '987654321',
    });
    const outboxReassigned = new Outbox(
      embedded.db,
      new Authorization(reassignedConfig),
      new JsonLogger(),
      reassignedConfig,
    );
    await outboxReassigned.deliverOne('123456', async () => {
      sent = true;
    });
    expect(sent).toBe(false);
    expect(
      (
        await embedded.db.outboundMessage.findUniqueOrThrow({
          where: { id: blocked.id },
        })
      ).status,
    ).toBe('FAILED');
  });

  test('forwarded @hh_rabota_bot messages commit atomically, reject other bots, and roll back on stale lease', async () => {
    const config = baseConfig();
    const auth = new Authorization(config);
    const google = {
      configured: jest.fn(async () => false),
      gmailMessages: jest.fn(async () => []),
    } as unknown as GoogleWorkSource;
    const hhAlerts = new HhAlertService(
      config,
      embedded.db,
      auth,
      google,
      new JsonLogger(),
    );
    const tasks = new TaskService(auth);
    const inbox = new Inbox(embedded.db, auth, config);
    const interpret = jest.fn<Orchestrator['prepare']>();
    const dispatcher = new Dispatcher(
      embedded.db,
      auth,
      tasks,
      { prepare: interpret } as unknown as Orchestrator,
      inbox,
      new JsonLogger(),
      new ActionExecutor(
        tasks,
        new NoteService(auth),
        new ReminderService(auth, config, embedded.db),
      ),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      hhAlerts,
    );

    const makeForward = (id: number, username: string, text: string) => ({
      update_id: id,
      message: {
        message_id: id,
        date: 1790000100 + id,
        from: { id: 123456789, is_bot: false, first_name: 'Owner' },
        chat: { id: 123456789, type: 'private' as const, first_name: 'Owner' },
        forward_origin: {
          type: 'user' as const,
          date: 1790000000 + id,
          sender_user: {
            id: 42,
            is_bot: true,
            first_name: 'HH',
            username,
          },
        },
        text,
      },
    });

    await inbox.ingest('123456', [
      makeForward(
        1,
        'hh_rabota_bot',
        'Senior Backend\nhttps://hh.uz/vacancy/7001\nDevOps\nhttps://hh.ru/vacancy/7002',
      ),
      makeForward(
        2,
        'hh_rabota_bot',
        'Senior Backend\nhttps://hh.uz/vacancy/7001\nDevOps\nhttps://hh.ru/vacancy/7002',
      ),
      makeForward(3, 'random_other_bot', 'https://hh.uz/vacancy/7003'),
    ]);

    for (let i = 0; i < 3; i++) {
      await dispatcher.process((await inbox.claim('123456'))!);
    }
    expect(interpret).not.toHaveBeenCalled();

    const firstReply = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: '123456:1:reply:0' },
    });
    expect(firstReply.text).toContain('2 vacancy link(s), 2 new');
    const secondReply = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: '123456:2:reply:0' },
    });
    expect(secondReply.text).toContain('2 vacancy link(s), 0 new');
    const thirdReply = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: '123456:3:reply:0' },
    });
    expect(thirdReply.text).not.toContain('vacancy link');
    expect(await embedded.db.hhAlertVacancy.count()).toBe(2);

    // Transaction rollback check: if a transaction fails after addForwarded writes, nothing commits.
    const owner = await embedded.db.user.findUniqueOrThrow({
      where: { telegramId: '123456789' },
    });
    await expect(
      embedded.db.$transaction(async (tx) => {
        await hhAlerts.addForwarded(tx, owner.id, {
          forwardedAt: 1790000999,
          text: 'Rolled Back Role\nhttps://hh.uz/vacancy/9001',
          urls: [],
        });
        throw new Error('SIMULATED_TX_FAILURE');
      }),
    ).rejects.toThrow('SIMULATED_TX_FAILURE');
    expect(
      await embedded.db.hhAlertVacancy.findUnique({
        where: { ownerId_vacancyId: { ownerId: owner.id, vacancyId: '9001' } },
      }),
    ).toBeNull();
  });

  test('enforces HhAlertVacancy SQL CHECK constraint and handles Gmail outage safely', async () => {
    const owner = await embedded.db.user.create({
      data: { telegramId: '123456789' },
    });
    await expect(
      embedded.db.hhAlertVacancy.create({
        data: {
          ownerId: owner.id,
          vacancyId: 'not-a-number',
          title: 'Invalid ID',
          url: 'https://hh.uz/vacancy/1',
          gmailId: 'g1',
        },
      }),
    ).rejects.toThrow();

    const config = baseConfig();
    const google = {
      configured: jest.fn(async () => true),
      gmailMessages: jest.fn(async () => {
        throw new Error('GMAIL_API_503 secret-token-must-not-leak');
      }),
    } as unknown as GoogleWorkSource;
    const service = new HhAlertService(
      config,
      embedded.db,
      new Authorization(config),
      google,
      new JsonLogger(),
    );
    const reply = await service.scan(owner.id);
    expect(reply).toContain('HH alert emails could not be read');
    expect(reply).not.toContain('secret-token-must-not-leak');
    expect(await embedded.db.hhAlertMessage.count()).toBe(0);
    expect(await embedded.db.hhAlertVacancy.count()).toBe(0);
    expect(await embedded.db.outboundMessage.count()).toBe(0);
  });
});
