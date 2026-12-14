import 'reflect-metadata';
import { jest } from '@jest/globals';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Authorization } from '../src/auth/auth.js';
import { JsonLogger } from '../src/common/logger.js';
import { AiBudget } from '../src/llm/budget.js';
import { NoteService } from '../src/notes/notes.js';
import { OperatorAlertService } from '../src/ops/operator-alerts.js';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { TaskService } from '../src/tasks/tasks.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { Inbox } from '../src/telegram/inbox.js';
import { Outbox } from '../src/telegram/outbox.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('operator alerts and /budget status (embedded PostgreSQL)', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;

  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });

  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "OutboundMessage", "TelegramUpdate", "ExecutionRecord", "PendingAction", "AiUsage", "Reminder", "User" CASCADE',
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
      LLM_PROVIDER: 'openai',
      LLM_MONTHLY_BUDGET_USD: '10',
      OPERATOR_ALERTS_ENABLED: 'true',
      ...overrides,
    });
  }

  function makeDispatcher(
    config: ReturnType<typeof baseConfig>,
    operatorAlerts: OperatorAlertService,
    prepare?: Orchestrator['prepare'],
  ) {
    const auth = new Authorization(config);
    const tasks = new TaskService(auth);
    const inbox = new Inbox(embedded.db, auth, config);
    const dispatcher = new Dispatcher(
      embedded.db,
      auth,
      tasks,
      {
        prepare: prepare ?? jest.fn<Orchestrator['prepare']>(),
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
      undefined,
      undefined,
      operatorAlerts,
    );
    return { inbox, dispatcher };
  }

  test('/budget command and natural-language getBudgetStatus report spend, breakdown, and uncertain count', async () => {
    const config = baseConfig();
    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const budget = new AiBudget(embedded.db, config, logger);
    const operatorAlerts = new OperatorAlertService(
      config,
      embedded.db,
      auth,
      budget,
      logger,
    );
    const currentPeriod = new Date().toISOString().slice(0, 7);

    await embedded.db.aiUsage.createMany({
      data: [
        {
          requestId: 'req-1',
          provider: 'openai',
          model: 'gpt-6-luna',
          period: currentPeriod,
          amount: '1.25000000',
          status: 'COMPLETE',
        },
        {
          requestId: 'req-2',
          provider: 'deepseek',
          model: 'deepseek-flash',
          period: currentPeriod,
          amount: '0.50000000',
          status: 'UNCERTAIN',
        },
      ],
    });

    const prepare = jest.fn<Orchestrator['prepare']>(async () => ({
      kind: 'tool',
      action: { name: 'getBudgetStatus', args: {} },
    }));
    const { inbox, dispatcher } = makeDispatcher(
      config,
      operatorAlerts,
      prepare,
    );

    await inbox.ingest('123456', [
      {
        update_id: 1,
        message: {
          message_id: 10,
          date: 1761540000,
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          from: { id: 123456789, is_bot: false, first_name: 'Owner' },
          text: '/budget',
        },
      },
      {
        update_id: 2,
        message: {
          message_id: 11,
          date: 1761540005,
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          from: { id: 123456789, is_bot: false, first_name: 'Owner' },
          text: 'how much AI budget is left?',
        },
      },
    ]);

    const firstKey = await inbox.claim('123456');
    expect(firstKey).toBeTruthy();
    await dispatcher.process(firstKey!);

    const secondKey = await inbox.claim('123456');
    expect(secondKey).toBeTruthy();
    await dispatcher.process(secondKey!);

    expect(prepare).toHaveBeenCalledTimes(1);

    const replies = await embedded.db.outboundMessage.findMany({
      orderBy: { createdAt: 'asc' },
    });
    expect(replies).toHaveLength(2);
    for (const reply of replies) {
      expect(reply.text).toContain(
        `AI Budget (${currentPeriod} UTC): $1.7500 / $10.00 (18%)`,
      );
      expect(reply.text).toContain(
        'Remaining: $8.2500 · Active provider: openai · Requests: 2',
      );
      expect(reply.text).toContain(
        'Provider breakdown: deepseek $0.5000 (1), openai $1.2500 (1)',
      );
      expect(reply.text).toContain(
        '1 uncertain reservation(s) retained conservatively.',
      );
    }
  });

  test('owner isolation blocks second allowlisted user on /budget with friendly reply', async () => {
    const config = baseConfig();
    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const budget = new AiBudget(embedded.db, config, logger);
    const operatorAlerts = new OperatorAlertService(
      config,
      embedded.db,
      auth,
      budget,
      logger,
    );
    const { inbox, dispatcher } = makeDispatcher(config, operatorAlerts);

    await inbox.ingest('123456', [
      {
        update_id: 10,
        message: {
          message_id: 20,
          date: 1761540000,
          chat: { id: 987654321, type: 'private', first_name: 'Other' },
          from: { id: 987654321, is_bot: false, first_name: 'Other' },
          text: '/budget',
        },
      },
    ]);

    const key = await inbox.claim('123456');
    expect(key).toBeTruthy();
    await dispatcher.process(key!);

    const reply = await embedded.db.outboundMessage.findFirstOrThrow();
    expect(reply.chatId).toBe('987654321');
    expect(reply.text).toBe(
      'Budget and operator status are private to the configured work owner.',
    );
  });

  test('checkAndQueue queues budget 80% and 100% alerts once per billing period', async () => {
    const config = baseConfig();
    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const budget = new AiBudget(embedded.db, config, logger);
    const operatorAlerts = new OperatorAlertService(
      config,
      embedded.db,
      auth,
      budget,
      logger,
    );
    await embedded.db.user.create({ data: { telegramId: '123456789' } });
    const now = new Date('2026-10-15T12:00:00Z');
    const period = '2026-10';

    await embedded.db.aiUsage.create({
      data: {
        requestId: 'req-80',
        provider: 'openai',
        model: 'gpt-6-luna',
        period,
        amount: '8.20000000',
        status: 'COMPLETE',
      },
    });

    expect(await operatorAlerts.checkAndQueue('123456', () => true, now)).toBe(
      1,
    );
    expect(await operatorAlerts.checkAndQueue('123456', () => true, now)).toBe(
      0,
    );

    const msgs80 = await embedded.db.outboundMessage.findMany();
    expect(msgs80).toHaveLength(1);
    expect(msgs80[0]!.operationKey).toBe('op-alert:123456:budget-80:2026-10');
    expect(msgs80[0]!.text).toContain('passed 80% ($8.20 / $10.00)');

    await embedded.db.aiUsage.create({
      data: {
        requestId: 'req-100',
        provider: 'openai',
        model: 'gpt-6-luna',
        period,
        amount: '2.00000000',
        status: 'COMPLETE',
      },
    });

    expect(await operatorAlerts.checkAndQueue('123456', () => true, now)).toBe(
      1,
    );
    expect(await operatorAlerts.checkAndQueue('123456', () => true, now)).toBe(
      0,
    );

    const msgs100 = await embedded.db.outboundMessage.findMany({
      orderBy: { createdAt: 'asc' },
    });
    expect(msgs100).toHaveLength(2);
    expect(msgs100[1]!.operationKey).toBe('op-alert:123456:budget-100:2026-10');
    expect(msgs100[1]!.text).toContain('reached $10.20 / $10.00');
  });

  test('checkAndQueue alerts on aging Google OAuth credentials, deduplicates, and re-alerts after refresh ages', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'graffhq-op-alert-'));
    try {
      const credPath = join(dir, 'google.json');
      await writeFile(credPath, '{}', 'utf8');
      const now = new Date('2026-10-15T12:00:00Z');
      const oldMtime = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
      await utimes(credPath, oldMtime, oldMtime);

      const config = baseConfig({
        GOOGLE_CLIENT_ID: 'client-id',
        GOOGLE_CLIENT_SECRET: 'client-secret',
        GOOGLE_TOKEN_KEY: 'ab'.repeat(32),
        GOOGLE_CREDENTIALS_PATH: credPath,
      });
      const auth = new Authorization(config);
      const logger = new JsonLogger();
      const operatorAlerts = new OperatorAlertService(
        config,
        embedded.db,
        auth,
        new AiBudget(embedded.db, config, logger),
        logger,
      );
      await embedded.db.user.create({ data: { telegramId: '123456789' } });

      expect(
        await operatorAlerts.checkAndQueue('123456', () => true, now),
      ).toBe(1);
      expect(
        await operatorAlerts.checkAndQueue('123456', () => true, now),
      ).toBe(0);

      const firstMsgs = await embedded.db.outboundMessage.findMany();
      expect(firstMsgs).toHaveLength(1);
      expect(firstMsgs[0]!.operationKey).toBe(
        `op-alert:123456:google-token-expiry:${Math.floor(oldMtime.getTime())}`,
      );
      expect(firstMsgs[0]!.text).toContain('6.0 days old');
      expect(firstMsgs[0]!.text).toContain('pnpm google:connect');

      // Refreshed credentials (< 5.5 days old) produce no new alert.
      const freshMtime = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      await utimes(credPath, freshMtime, freshMtime);
      expect(
        await operatorAlerts.checkAndQueue('123456', () => true, now),
      ).toBe(0);

      // Once the refreshed credentials age >= 5.5 days, a new alert is queued.
      const laterNow = new Date(freshMtime.getTime() + 6 * 24 * 60 * 60 * 1000);
      expect(
        await operatorAlerts.checkAndQueue('123456', () => true, laterNow),
      ).toBe(1);
      const allMsgs = await embedded.db.outboundMessage.findMany({
        orderBy: { createdAt: 'asc' },
      });
      expect(allMsgs).toHaveLength(2);
      expect(allMsgs[1]!.operationKey).toBe(
        `op-alert:123456:google-token-expiry:${Math.floor(freshMtime.getTime())}`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('checkAndQueue alerts once per terminal failed reminder without echoing private reminder text', async () => {
    const config = baseConfig();
    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const operatorAlerts = new OperatorAlertService(
      config,
      embedded.db,
      auth,
      new AiBudget(embedded.db, config, logger),
      logger,
    );
    const owner = await embedded.db.user.create({
      data: { telegramId: '123456789' },
    });
    const now = new Date('2026-10-15T12:00:00Z');
    const reminder = await embedded.db.reminder.create({
      data: {
        ownerId: owner.id,
        number: 42,
        message: 'Secret private dental appointment',
        dueAt: new Date(now.getTime() - 3600000),
        timezone: 'Asia/Tashkent',
        botId: '123456',
        chatId: '123456789',
        sourceKey: 'rem-42',
        status: 'FAILED',
        updatedAt: now,
      },
    });

    expect(await operatorAlerts.checkAndQueue('123456', () => true, now)).toBe(
      1,
    );
    expect(await operatorAlerts.checkAndQueue('123456', () => true, now)).toBe(
      0,
    );

    const msg = await embedded.db.outboundMessage.findFirstOrThrow();
    expect(msg.operationKey).toBe(
      `op-alert:123456:reminder-failed:${reminder.id}`,
    );
    expect(msg.text).toBe(
      'Operator alert: Reminder #42 permanently failed delivery. Run /reminders all to review.',
    );
    expect(msg.text).not.toContain('Secret private dental appointment');
  });

  test('Outbox.deliverOne blocks queued op-alert messages when disabled or work owner changes', async () => {
    const config = baseConfig();
    const owner = await embedded.db.user.create({
      data: { telegramId: '123456789' },
    });
    const queued = await embedded.db.outboundMessage.create({
      data: {
        operationKey: 'op-alert:123456:budget-80:2026-10',
        botId: '123456',
        ownerId: owner.id,
        chatId: '123456789',
        text: 'Operator alert: test',
      },
    });

    const disabledConfig = baseConfig({ OPERATOR_ALERTS_ENABLED: 'false' });
    const outboxDisabled = new Outbox(
      embedded.db,
      new Authorization(disabledConfig),
      new JsonLogger(),
      disabledConfig,
    );
    let sent = false;
    await outboxDisabled.deliverOne('123456', async () => {
      sent = true;
    });
    expect(sent).toBe(false);
    const blockedDisabled = await embedded.db.outboundMessage.findUniqueOrThrow(
      {
        where: { id: queued.id },
      },
    );
    expect(blockedDisabled.status).toBe('FAILED');
    expect(blockedDisabled.errorCode).toBe('DELIVERY_REJECTED');

    await embedded.db.outboundMessage.update({
      where: { id: queued.id },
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
    const blockedReassigned =
      await embedded.db.outboundMessage.findUniqueOrThrow({
        where: { id: queued.id },
      });
    expect(blockedReassigned.status).toBe('FAILED');
    expect(blockedReassigned.errorCode).toBe('DELIVERY_REJECTED');

    // Sanity check: when enabled and work owner matches, delivery succeeds.
    await embedded.db.outboundMessage.update({
      where: { id: queued.id },
      data: { status: 'PENDING', nextAttemptAt: new Date(0) },
    });
    const outboxValid = new Outbox(
      embedded.db,
      new Authorization(config),
      new JsonLogger(),
      config,
    );
    await outboxValid.deliverOne('123456', async () => {
      sent = true;
    });
    expect(sent).toBe(true);
    expect(
      (
        await embedded.db.outboundMessage.findUniqueOrThrow({
          where: { id: queued.id },
        })
      ).status,
    ).toBe('SUCCEEDED');
  });
});
