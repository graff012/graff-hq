import 'reflect-metadata';
import { jest } from '@jest/globals';
import { Authorization } from '../src/auth/auth.js';
import type { HhAlertService } from '../src/career/hh-alerts.js';
import { UserError } from '../src/common/errors.js';
import { JsonLogger } from '../src/common/logger.js';
import type { Database } from '../src/database/database.js';
import { DashboardService } from '../src/dashboard/dashboard.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { AiBudget } from '../src/llm/budget.js';
import type { MtprotoChannelClient } from '../src/research/mtproto-client.js';
import type { MtprotoChannelService } from '../src/research/mtproto-channels.js';
import type { XResearchService } from '../src/research/x-service.js';
import { TaskService } from '../src/tasks/tasks.js';
import type { GoogleWorkSource } from '../src/work/google.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('DashboardService (embedded PostgreSQL)', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  const botId = '123456';
  const ownerTelegramId = '123456789';

  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });

  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "DashboardSnapshot", "OutboundMessage", "ExecutionRecord", "Task", "Reminder", "Note", "ResearchItem", "HhAlertVacancy", "TrackedJob", "CareerPreference", "AiUsage", "User" CASCADE',
    );
  });

  afterAll(async () => {
    await embedded.close();
  });

  function trackedDb() {
    let depth = 0;
    const db = new Proxy(embedded.db, {
      get(target, property) {
        if (property === '$transaction') {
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
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as Database;
    return { db, getDepth: () => depth };
  }

  test('Migration #14 enforces DashboardSnapshot_kind_check constraint', async () => {
    const owner = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId },
    });
    await expect(
      embedded.db.dashboardSnapshot.create({
        data: {
          ownerId: owner.id,
          kind: 'INVALID_KIND',
          periodKey: '2026-12-16',
          payload: {},
        },
      }),
    ).rejects.toThrow();

    const valid = await embedded.db.dashboardSnapshot.create({
      data: {
        ownerId: owner.id,
        kind: 'HOURLY',
        periodKey: '2026-12-16T09',
        payload: { ok: true },
      },
    });
    expect(valid.kind).toBe('HOURLY');
  });

  test('refreshHourly fetches outside transactions, sorts SWE jobs, filters HH emails, curates daily articles once per day, and scrubs secrets', async () => {
    const { db, getDepth } = trackedDb();
    const secretToken = 'super-secret-dashboard-token-999';
    const openaiSecret = 'sk-test-openai-secret-value-123456';
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: ownerTelegramId,
      TELEGRAM_BOT_TOKEN: `${botId}:ABCDEFGHIJKLMNOPQRSTUVWXYZ`,
      WORK_OWNER_TELEGRAM_ID: ownerTelegramId,
      MTPROTO_ENABLED: 'true',
      MTPROTO_API_ID: '12345',
      MTPROTO_API_HASH: '0123456789abcdef0123456789abcdef',
      MTPROTO_SESSION_KEY: 'a'.repeat(64),
      MTPROTO_DM_READ_ENABLED: 'true',
      MTPROTO_CHANNELS: '["uzdev_jobs","pivotuzbekistan","margulanseissembai"]',
      DASHBOARD_TOKEN: secretToken,
      OPENAI_API_KEY: openaiSecret,
      XAI_SEARCH_ENABLED: 'false',
    });
    const owner = await embedded.db.user.create({
      data: {
        telegramId: ownerTelegramId,
        timezone: 'Asia/Tashkent',
        taskCounter: 2,
        noteCounter: 1,
        researchCounter: 4,
      },
    });
    await embedded.db.careerPreference.create({
      data: {
        ownerId: owner.id,
        roles: ['Backend Developer'],
        skills: ['TypeScript', 'NestJS'],
        remote: true,
      },
    });
    await embedded.db.hhAlertVacancy.createMany({
      data: [
        {
          ownerId: owner.id,
          vacancyId: '1001',
          title: 'Cashier at Supermarket',
          url: 'https://hh.uz/vacancy/1001',
          gmailId: 'g-1',
          foundAt: new Date('2026-12-16T04:00:00Z'),
        },
        {
          ownerId: owner.id,
          vacancyId: '1002',
          title: 'Senior Backend Developer (TypeScript, NestJS, PostgreSQL)',
          url: 'https://hh.uz/vacancy/1002',
          gmailId: 'g-2',
          foundAt: new Date('2026-12-16T04:10:00Z'),
        },
      ],
    });
    await embedded.db.researchItem.createMany({
      data: [
        {
          ownerId: owner.id,
          number: 1,
          sourceUrl: 'https://t.me/uzdev_jobs/10',
          canonicalUrl: 'https://t.me/uzdev_jobs/10',
          sourceDomain: 't.me',
          note: `Hiring Backend Developer with TypeScript and NestJS ${secretToken}`,
          origin: 'TELEGRAM_CHANNEL',
          sourcePublishedAt: new Date('2026-12-16T03:00:00Z'),
          sourceKey: 'r-1',
        },
        {
          ownerId: owner.id,
          number: 2,
          sourceUrl: 'https://t.me/pivotuzbekistan/20',
          canonicalUrl: 'https://t.me/pivotuzbekistan/20',
          sourceDomain: 't.me',
          note: 'OpenAI and DeepSeek release new coding benchmarks for engineers',
          origin: 'TELEGRAM_CHANNEL',
          sourcePublishedAt: new Date('2026-12-16T03:30:00Z'),
          sourceKey: 'r-2',
        },
        {
          ownerId: owner.id,
          number: 3,
          sourceUrl: 'https://t.me/margulanseissembai/30',
          canonicalUrl: 'https://t.me/margulanseissembai/30',
          sourceDomain: 't.me',
          note: 'Protect morning focus with fewer distractions and clearer priorities',
          origin: 'TELEGRAM_CHANNEL',
          sourcePublishedAt: new Date('2026-12-16T03:45:00Z'),
          sourceKey: 'r-3',
        },
      ],
    });
    await embedded.db.task.create({
      data: {
        ownerId: owner.id,
        number: 1,
        title: 'Ship dashboard',
        dueKind: 'DATE',
        dueDate: new Date('2026-12-16T00:00:00Z'),
        dueTimezone: 'Asia/Tashkent',
        sourceKey: 't-1',
      },
    });
    await embedded.db.note.create({
      data: {
        ownerId: owner.id,
        number: 1,
        title: 'Architecture idea',
        content: `Keep dashboard calm and clean ${openaiSecret}`,
        sourceKey: 'n-1',
      },
    });

    const depthsDuringCalls: number[] = [];
    const mtproto = {
      enabled: true,
      syncNow: jest.fn(async () => {
        depthsDuringCalls.push(getDepth());
        return {
          saved: 0,
          skippedCooldown: 0,
          failed: 0,
          summary: 'Synced 3/3',
        };
      }),
    } as unknown as MtprotoChannelService;

    const mtprotoClient = {
      listUnreadDialogs: jest.fn(async () => {
        depthsDuringCalls.push(getDepth());
        return [
          {
            peerId: '501',
            kind: 'dm' as const,
            title: 'Alex',
            username: 'alex',
            unreadCount: 2,
            lastMessageAt: 1700000000,
            lastPreview: 'Hey, check this',
          },
        ];
      }),
    } as unknown as MtprotoChannelClient;

    const hhAlerts = {
      scan: jest.fn(async () => {
        depthsDuringCalls.push(getDepth());
        return 'Checked 0 emails';
      }),
    } as unknown as HhAlertService;

    const google = {
      gmail: jest.fn(async () => {
        depthsDuringCalls.push(getDepth());
        return {
          source: 'gmail' as const,
          status: 'ready' as const,
          truncated: false,
          fetchedAt: '2026-12-16T04:20:00Z',
          message: 'Unread inbox headers only',
          items: [
            {
              id: 'm1',
              source: 'gmail' as const,
              title: 'New vacancies from hh.uz',
              details: 'Unread email; from noreply@hh.uz',
              when: '2026-12-16T04:05:00Z',
              whenLabel: 'received' as const,
              url: 'https://mail.google.com/mail/u/0/#all/m1',
            },
            {
              id: 'm2',
              source: 'gmail' as const,
              title: 'Odoo contract renewal',
              details: 'Unread email; from finance@client.example',
              when: '2026-12-16T04:15:00Z',
              whenLabel: 'received' as const,
              url: 'https://mail.google.com/mail/u/0/#all/m2',
            },
          ],
        };
      }),
    } as unknown as GoogleWorkSource;

    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const budget = new AiBudget(db, config, logger);
    const service = new DashboardService(
      config,
      db,
      auth,
      logger,
      budget,
      mtproto,
      mtprotoClient,
      hhAlerts,
      google,
      undefined,
    );

    const now1 = new Date('2026-12-16T04:20:00Z'); // 09:20 Asia/Tashkent
    const res1 = await service.refreshHourly({ now: now1 });
    expect(res1).not.toBeNull();
    expect(depthsDuringCalls.every((d) => d === 0)).toBe(true);

    // HH jobs sorted with SWE vacancy first, Cashier last
    expect(res1!.jobs.hhJobs[0]!.vacancyId).toBe('1002');
    expect(res1!.jobs.hhJobs[0]!.isSoftwareEngineer).toBe(true);
    expect(res1!.jobs.hhJobs[1]!.vacancyId).toBe('1001');
    expect(res1!.jobs.hhJobs[1]!.isSoftwareEngineer).toBe(false);

    // Telegram SWE job included
    expect(res1!.jobs.telegramJobs.length).toBe(1);
    expect(res1!.jobs.telegramJobs[0]!.channel).toBe('uzdev_jobs');

    // HH email filtered out of Important Emails
    expect(res1!.emails.items.length).toBe(1);
    expect(res1!.emails.items[0]!.title).toBe('Odoo contract renewal');

    // X news disabled -> setup_needed
    expect(res1!.xNews.status).toBe('setup_needed');

    // Daily articles curated (1 tech, 1 life)
    expect(res1!.dailyArticles.date).toBe('2026-12-16');
    expect(res1!.dailyArticles.tech.length).toBe(1);
    expect(res1!.dailyArticles.life.length).toBe(1);

    // Live overlay
    expect(res1!.todos.today.length).toBe(1);
    expect(res1!.ideas.length).toBe(1);

    // Zero secrets leaked anywhere
    const serialized = JSON.stringify(res1);
    expect(serialized).not.toContain(secretToken);
    expect(serialized).not.toContain(openaiSecret);
    expect(serialized).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWXYZ');

    // Add a new life article later the same day; same-day hourly refresh should reuse today's DAILY_ARTICLES snapshot
    await embedded.db.researchItem.create({
      data: {
        ownerId: owner.id,
        number: 4,
        sourceUrl: 'https://t.me/bankir/99',
        canonicalUrl: 'https://t.me/bankir/99',
        sourceDomain: 't.me',
        note: 'Another life post added later in the day',
        origin: 'TELEGRAM_CHANNEL',
        sourcePublishedAt: new Date('2026-12-16T05:00:00Z'),
        sourceKey: 'r-4',
      },
    });
    const res2 = await service.refreshHourly({
      now: new Date('2026-12-16T05:20:00Z'),
    });
    expect(res2!.dailyArticles.life.length).toBe(1);
    expect(res2!.dailyArticles.life[0]!.source).toBe('@margulanseissembai');
  });

  test('refreshHourly caches X news within interval and isolates connector failures', async () => {
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: ownerTelegramId,
      WORK_OWNER_TELEGRAM_ID: ownerTelegramId,
      XAI_SEARCH_ENABLED: 'true',
      XAI_API_KEY: 'xai-test-key-123456',
      DASHBOARD_X_INTERVAL_HOURS: '6',
    });
    const owner = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId, timezone: 'Asia/Tashkent' },
    });
    const google = {
      gmail: jest.fn(async () => {
        throw new Error('GMAIL_DOWN');
      }),
    } as unknown as GoogleWorkSource;
    const xResearch = {
      prepare: jest.fn(async () => ({
        kind: 'work' as const,
        operation: 'searchX',
        text: 'X Search\nhttps://x.com/openai/status/1234567890\nDone.',
      })),
    } as unknown as XResearchService;

    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const budget = new AiBudget(embedded.db, config, logger);
    const service = new DashboardService(
      config,
      embedded.db,
      auth,
      logger,
      budget,
      undefined,
      undefined,
      undefined,
      google,
      xResearch,
    );

    const t1 = new Date('2026-12-16T04:00:00Z');
    const r1 = await service.refreshHourly({ now: t1 });
    expect(r1!.emails.status).toBe('unavailable');
    expect(r1!.xNews.status).toBe('ready');
    expect(r1!.xNews.items).toEqual([
      { url: 'https://x.com/openai/status/1234567890' },
    ]);
    expect(xResearch.prepare).toHaveBeenCalledTimes(1);

    // Within 6h window -> reuses cached X links without calling xResearch again
    const t2 = new Date('2026-12-16T06:00:00Z');
    const r2 = await service.refreshHourly({ now: t2 });
    expect(r2!.xNews.items).toEqual([
      { url: 'https://x.com/openai/status/1234567890' },
    ]);
    expect(xResearch.prepare).toHaveBeenCalledTimes(1);
    expect(owner.id).toBeTruthy();
  });

  test('runTodoReminder queues idempotent Telegram message with inline done buttons and skips when empty', async () => {
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: ownerTelegramId,
      TELEGRAM_BOT_TOKEN: `${botId}:ABCDEFGHIJKLMNOPQRSTUVWXYZ`,
      WORK_OWNER_TELEGRAM_ID: ownerTelegramId,
      TODO_REMINDER_ENABLED: 'true',
    });
    const owner = await embedded.db.user.create({
      data: {
        telegramId: ownerTelegramId,
        timezone: 'Asia/Tashkent',
        taskCounter: 2,
      },
    });
    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const budget = new AiBudget(embedded.db, config, logger);
    const service = new DashboardService(
      config,
      embedded.db,
      auth,
      logger,
      budget,
    );

    // Morning window 09:20 Asia/Tashkent (04:20Z), no urgent tasks -> skipped
    const morning = new Date('2026-12-16T04:20:00Z');
    expect(await service.runTodoReminder(botId, () => true, morning)).toBe(
      false,
    );

    // Add overdue + due-today tasks
    await embedded.db.task.createMany({
      data: [
        {
          ownerId: owner.id,
          number: 1,
          title: 'Fix migration checksum',
          dueKind: 'DATE',
          dueDate: new Date('2026-12-15T00:00:00Z'),
          dueTimezone: 'Asia/Tashkent',
          sourceKey: 'todo-1',
        },
        {
          ownerId: owner.id,
          number: 2,
          title: 'Review PR #42',
          dueKind: 'DATE',
          dueDate: new Date('2026-12-16T00:00:00Z'),
          dueTimezone: 'Asia/Tashkent',
          sourceKey: 'todo-2',
        },
      ],
    });

    expect(await service.runTodoReminder(botId, () => true, morning)).toBe(
      true,
    );
    // Replay in same morning window -> idempotent
    expect(await service.runTodoReminder(botId, () => true, morning)).toBe(
      false,
    );

    const outbound = await embedded.db.outboundMessage.findMany({
      where: { ownerId: owner.id },
    });
    expect(outbound.length).toBe(1);
    expect(outbound[0]!.text).toContain('#1 Fix migration checksum');
    expect(outbound[0]!.text).toContain('#2 Review PR #42');
    expect(JSON.stringify(outbound[0]!.buttons)).toContain('task:done:1');
    expect(JSON.stringify(outbound[0]!.buttons)).toContain('task:done:2');
  });

  test('createTodo & toggleTodo persist tasks, expose doneToday, and enforce validation & owner isolation', async () => {
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: ownerTelegramId,
      WORK_OWNER_TELEGRAM_ID: ownerTelegramId,
    });
    const owner = await embedded.db.user.create({
      data: {
        telegramId: ownerTelegramId,
        timezone: 'Asia/Tashkent',
        taskCounter: 0,
      },
    });
    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const budget = new AiBudget(embedded.db, config, logger);
    const tasks = new TaskService(auth);
    const service = new DashboardService(
      config,
      embedded.db,
      auth,
      logger,
      budget,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      tasks,
    );

    // Invalid titles rejected
    await expect(service.createTodo('')).rejects.toThrow(UserError);
    await expect(service.createTodo('   ')).rejects.toThrow(UserError);
    await expect(service.createTodo('a'.repeat(301))).rejects.toThrow(
      UserError,
    );
    await expect(service.createTodo('bad\u0000title')).rejects.toThrow(
      UserError,
    );

    // Create task via dashboard
    const created = await service.createTodo('  Ship TUI dashboard  ');
    expect(created.todos.openCount).toBe(1);
    expect(created.todos.noDeadline).toEqual([
      expect.objectContaining({
        number: 1,
        title: 'Ship TUI dashboard',
        dueKind: 'NONE',
      }),
    ]);
    expect(created.todos.doneToday).toEqual([]);
    expect(created.todos.doneTodayCount).toBe(0);

    // Toggle OPEN -> DONE (visible in doneToday)
    const completed = await service.toggleTodo(1);
    expect(completed.todos.openCount).toBe(0);
    expect(completed.todos.noDeadline).toEqual([]);
    expect(completed.todos.doneTodayCount).toBe(1);
    expect(completed.todos.doneToday).toEqual([
      { number: 1, title: 'Ship TUI dashboard' },
    ]);

    // Toggle DONE -> OPEN (reopened)
    const reopened = await service.toggleTodo(1);
    expect(reopened.todos.openCount).toBe(1);
    expect(reopened.todos.noDeadline).toHaveLength(1);
    expect(reopened.todos.doneTodayCount).toBe(0);
    expect(reopened.todos.doneToday).toEqual([]);

    // Missing or invalid task number
    await expect(service.toggleTodo(999)).rejects.toThrow(UserError);
    await expect(service.toggleTodo(0)).rejects.toThrow(UserError);

    // Owner isolation: inactive owner cannot create or toggle
    await embedded.db.user.update({
      where: { id: owner.id },
      data: { active: false },
    });
    await expect(service.createTodo('Should fail')).rejects.toThrow(UserError);
    await expect(service.toggleTodo(1)).rejects.toThrow(UserError);
  });
});
