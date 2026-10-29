import 'reflect-metadata';
import type { Prisma } from '../src/generated/prisma/client.js';
import type { Database } from '../src/database/database.js';
import { Authorization } from '../src/auth/auth.js';
import { TaskService } from '../src/tasks/tasks.js';
import { NoteService } from '../src/notes/notes.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { Inbox } from '../src/telegram/inbox.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Outbox } from '../src/telegram/outbox.js';
import { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { AiBudget } from '../src/llm/budget.js';
import { JsonLogger } from '../src/common/logger.js';
import { WorkService } from '../src/work/work.js';
import { snapshot, workItem } from '../src/work/http.js';
import type { LlmProvider } from '../src/llm/provider.js';
import type { LocalWorkSource } from '../src/work/local.js';
import type { GitHubWorkSource } from '../src/work/github.js';
import type { OdooWorkSource } from '../src/work/odoo.js';
import type { GoogleWorkSource } from '../src/work/google.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('work context and request persistence', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  let primary: string;
  let secondary: string;
  let depth = 0;
  let sourceCalls = 0;
  let modelCalls = 0;
  const config = makeConfig({
    TELEGRAM_ALLOWED_USER_IDS: '123456789,999',
    WORK_OWNER_TELEGRAM_ID: '123456789',
    LLM_PROVIDER: 'openai',
    OPENAI_API_KEY: 'test-placeholder',
  });
  const logger = new JsonLogger();
  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });
  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "OutboundMessage", "ExecutionRecord", "AiUsage", "TelegramPollingState", "User" CASCADE',
    );
    primary = (
      await embedded.db.user.create({ data: { telegramId: '123456789' } })
    ).id;
    secondary = (await embedded.db.user.create({ data: { telegramId: '999' } }))
      .id;
    await embedded.db.task.create({
      data: {
        ownerId: primary,
        number: 1,
        title: 'Primary work task',
        sourceKey: 'primary-task',
      },
    });
    await embedded.db.task.create({
      data: {
        ownerId: secondary,
        number: 1,
        title: 'OTHER OWNER PRIVATE TASK',
        sourceKey: 'other-task',
      },
    });
    depth = 0;
    sourceCalls = 0;
    modelCalls = 0;
  });
  afterAll(async () => {
    await embedded.close();
  });

  function setup() {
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
    const auth = new Authorization(config);
    const budget = new AiBudget(db, config, logger);
    const local = {
      configured: true,
      collect: async () => {
        expect(depth).toBe(0);
        sourceCalls++;
        return snapshot('local', 'ready', [
          workItem(
            'local',
            'workspace',
            'Workspace changes',
            'One changed entry',
          ),
        ]);
      },
    } as unknown as LocalWorkSource;
    const github = {
      configured: false,
      collect: async () => snapshot('github', 'setup_needed'),
    } as unknown as GitHubWorkSource;
    const odoo = {
      configured: false,
      collect: async () => snapshot('odoo', 'setup_needed'),
    } as unknown as OdooWorkSource;
    const google = {
      configured: async () => false,
      gmail: async () => snapshot('gmail', 'setup_needed'),
      calendar: async () => snapshot('calendar', 'setup_needed'),
    } as unknown as GoogleWorkSource;
    const provider: LlmProvider = {
      interpret: async () => ({
        proposal: {
          kind: 'tool',
          name: 'getWorkBriefing',
          args: { source: 'all' },
        },
        inputTokens: 50,
        outputTokens: 20,
      }),
      summarizeWork: async (data) => {
        expect(depth).toBe(0);
        modelCalls++;
        const parsed = JSON.parse(data) as { items: { id: string }[] };
        return {
          summary: {
            summary: 'Review the saved work.',
            priorities: [
              {
                sourceId: parsed.items[0]!.id,
                reason: 'Check this existing work item.',
              },
            ],
            caveats: ['Some sources need setup.'],
          },
          inputTokens: 100,
          outputTokens: 50,
        };
      },
    };
    const work = new WorkService(
      config,
      db,
      auth,
      budget,
      provider,
      local,
      github,
      odoo,
      google,
      logger,
    );
    const tasks = new TaskService(auth);
    const notes = new NoteService(auth);
    const reminders = new ReminderService(auth, config, db);
    const inbox = new Inbox(db, auth, config);
    const dispatcher = new Dispatcher(
      db,
      auth,
      tasks,
      new Orchestrator(config, db, auth, budget, provider, logger),
      inbox,
      logger,
      new ActionExecutor(tasks, notes, reminders),
      work,
    );
    return { db, work, inbox, dispatcher };
  }

  test('saved context is scoped to the designated work owner', async () => {
    const { work } = setup();
    const result = await work.prepare(
      {
        ownerId: primary,
        sourceKey: 'ctx',
        requestId: 'ctx',
        receivedAt: new Date(),
        timezone: 'Asia/Tashkent',
      },
      { mode: 'overview', source: 'all' },
    );
    expect(result.text).toContain('Primary work task');
    expect(result.text).not.toContain('OTHER OWNER PRIVATE TASK');
    await expect(
      work.prepare(
        {
          ownerId: secondary,
          sourceKey: 'ctx2',
          requestId: 'ctx2',
          receivedAt: new Date(),
          timezone: 'Asia/Tashkent',
        },
        { mode: 'overview', source: 'all' },
      ),
    ).rejects.toThrow('WORK_OWNER_REQUIRED');
  });
  test('source reads and model synthesis occur before the transactional reply commit', async () => {
    const { inbox, dispatcher } = setup();
    await inbox.ingest('work-bot', [
      {
        update_id: 1,
        message: {
          message_id: 1,
          date: Math.floor(Date.now() / 1000),
          from: { id: 123456789, is_bot: false, first_name: 'Owner' },
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          text: '/briefing',
        },
      },
    ]);
    await dispatcher.process((await inbox.claim('work-bot'))!);
    expect(sourceCalls).toBe(1);
    expect(modelCalls).toBe(1);
    const reply = await embedded.db.outboundMessage.findFirstOrThrow();
    expect(reply.text).toContain('AI work briefing');
    expect(reply.text).not.toContain('OTHER OWNER PRIVATE TASK');
    expect((await embedded.db.telegramUpdate.findFirstOrThrow()).status).toBe(
      'SUCCEEDED',
    );
    expect(
      (await embedded.db.executionRecord.findFirstOrThrow()).operation,
    ).toBe('getWorkBriefing');
    expect((await embedded.db.aiUsage.findFirstOrThrow()).status).toBe(
      'COMPLETE',
    );
    expect(await embedded.db.task.count({ where: { status: 'DONE' } })).toBe(0);
  });
  test('another allowed Telegram account gets a private denial without reading sources', async () => {
    const { inbox, dispatcher } = setup();
    await inbox.ingest('work-bot', [
      {
        update_id: 1,
        message: {
          message_id: 1,
          date: Math.floor(Date.now() / 1000),
          from: { id: 999, is_bot: false, first_name: 'Other' },
          chat: { id: 999, type: 'private', first_name: 'Other' },
          text: '/work',
        },
      },
    ]);
    await dispatcher.process((await inbox.claim('work-bot'))!);
    expect(sourceCalls).toBe(0);
    expect(modelCalls).toBe(0);
    expect(
      (await embedded.db.outboundMessage.findFirstOrThrow()).text,
    ).toContain('private to the configured work owner');
    expect(await embedded.db.aiUsage.count()).toBe(0);
  });
  test('queued work snapshots are blocked if work ownership changes before delivery', async () => {
    const { inbox, dispatcher, db } = setup();
    await inbox.ingest('work-bot', [
      {
        update_id: 1,
        message: {
          message_id: 1,
          date: Math.floor(Date.now() / 1000),
          from: { id: 123456789, is_bot: false, first_name: 'Owner' },
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          text: '/work local',
        },
      },
    ]);
    await dispatcher.process((await inbox.claim('work-bot'))!);
    const revoked = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789,999',
      WORK_OWNER_TELEGRAM_ID: '999',
    });
    const outbox = new Outbox(db, new Authorization(revoked), logger, revoked);
    let sends = 0;
    await outbox.deliverOne('work-bot', async () => {
      sends++;
    });
    expect(sends).toBe(0);
    expect((await db.outboundMessage.findFirstOrThrow()).status).toBe('FAILED');
  });
});
