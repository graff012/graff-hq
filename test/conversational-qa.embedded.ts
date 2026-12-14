import 'reflect-metadata';
import { jest } from '@jest/globals';
import { Authorization } from '../src/auth/auth.js';
import { HH_FORWARDED_PREFIX } from '../src/career/hh-forwarded.js';
import { JsonLogger } from '../src/common/logger.js';
import { AiBudget } from '../src/llm/budget.js';
import type { LlmProvider } from '../src/llm/provider.js';
import { NoteService } from '../src/notes/notes.js';
import { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { FORWARDED_RESEARCH_PREFIX } from '../src/research/forwarded.js';
import { TaskService } from '../src/tasks/tasks.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { Inbox } from '../src/telegram/inbox.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('conversational Q&A and bounded recent history (embedded PostgreSQL)', () => {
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

  function setup() {
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789,987654321',
      TELEGRAM_BOT_TOKEN: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      LLM_PROVIDER: 'openai',
      OPENAI_API_KEY: 'test-placeholder',
      LLM_MONTHLY_BUDGET_USD: '10',
    });
    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const budget = new AiBudget(embedded.db, config, logger);
    const interpret = jest.fn<LlmProvider['interpret']>();
    const provider: LlmProvider = { interpret };
    const orchestrator = new Orchestrator(
      config,
      embedded.db,
      auth,
      budget,
      provider,
      logger,
    );
    const tasks = new TaskService(auth);
    const inbox = new Inbox(embedded.db, auth, config);
    const dispatcher = new Dispatcher(
      embedded.db,
      auth,
      tasks,
      orchestrator,
      inbox,
      logger,
      new ActionExecutor(
        tasks,
        new NoteService(auth),
        new ReminderService(auth, config, embedded.db),
      ),
    );
    return { inbox, dispatcher, interpret };
  }

  test('passes recent operator alert as assistant history, excludes other users and forwarded payloads, and reconciles AI budget', async () => {
    const { inbox, dispatcher, interpret } = setup();

    const owner = await embedded.db.user.create({
      data: { telegramId: '123456789', active: true },
    });
    const otherUser = await embedded.db.user.create({
      data: { telegramId: '987654321', active: true },
    });

    const now = new Date();
    const alertText =
      'Operator alert: Google OAuth token is 43.9 days old. Re-authorize soon.';

    await embedded.db.outboundMessage.create({
      data: {
        operationKey: 'alert:google-oauth',
        botId: 'bot',
        ownerId: owner.id,
        chatId: '123456789',
        text: alertText,
        createdAt: new Date(now.getTime() - 60_000),
      },
    });

    // Other user's inbound and outbound messages must never appear in owner's history.
    await embedded.db.telegramUpdate.create({
      data: {
        key: 'bot:9001',
        botId: 'bot',
        updateId: 9001,
        ownerId: otherUser.id,
        chatId: '987654321',
        text: 'Secret from another user',
        status: 'SUCCEEDED',
        receivedAt: new Date(now.getTime() - 50_000),
        createdAt: new Date(now.getTime() - 50_000),
      },
    });
    await embedded.db.outboundMessage.create({
      data: {
        operationKey: 'other:reply',
        botId: 'bot',
        ownerId: otherUser.id,
        chatId: '987654321',
        text: 'Other user reply',
        createdAt: new Date(now.getTime() - 40_000),
      },
    });

    // Forwarded channel posts and HH bot forwards must never be passed in history.
    await embedded.db.telegramUpdate.create({
      data: {
        key: 'bot:9002',
        botId: 'bot',
        updateId: 9002,
        ownerId: owner.id,
        chatId: '123456789',
        text: `${FORWARDED_RESEARCH_PREFIX}${JSON.stringify({ url: 'https://t.me/example_chan/1', excerpt: 'Untrusted channel text', publishedAt: 1700000000 })}`,
        status: 'SUCCEEDED',
        receivedAt: new Date(now.getTime() - 30_000),
        createdAt: new Date(now.getTime() - 30_000),
      },
    });
    await embedded.db.telegramUpdate.create({
      data: {
        key: 'bot:9003',
        botId: 'bot',
        updateId: 9003,
        ownerId: owner.id,
        chatId: '123456789',
        text: `${HH_FORWARDED_PREFIX}${JSON.stringify({ text: 'Untrusted HH forward', urls: [], forwardedAt: 1700000000 })}`,
        status: 'SUCCEEDED',
        receivedAt: new Date(now.getTime() - 20_000),
        createdAt: new Date(now.getTime() - 20_000),
      },
    });

    const answer =
      'That alert means your Google OAuth token is nearly 44 days old and should be refreshed.';
    interpret.mockResolvedValue({
      proposal: { kind: 'clarify', text: answer },
      inputTokens: 150,
      outputTokens: 35,
    });

    await inbox.ingest('bot', [
      {
        update_id: 9004,
        message: {
          message_id: 9004,
          date: Math.floor(now.getTime() / 1000),
          from: { id: 123456789, is_bot: false, first_name: 'Owner' },
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          text: 'what?',
        },
      },
    ]);
    const claimed = await inbox.claim('bot');
    expect(claimed).not.toBeNull();
    await dispatcher.process(claimed!);

    expect(interpret).toHaveBeenCalledTimes(1);
    const [promptText, , history] = interpret.mock.calls[0]!;
    expect(promptText).toBe('what?');
    expect(history).toEqual([{ role: 'assistant', content: alertText }]);

    const serializedHistory = JSON.stringify(history);
    expect(serializedHistory).not.toContain('Secret from another user');
    expect(serializedHistory).not.toContain('Other user reply');
    expect(serializedHistory).not.toContain('Untrusted channel text');
    expect(serializedHistory).not.toContain('Untrusted HH forward');
    expect(serializedHistory).not.toContain('what?');

    const queued = await embedded.db.outboundMessage.findMany({
      where: { ownerId: owner.id, operationKey: { not: 'alert:google-oauth' } },
    });
    expect(queued).toHaveLength(1);
    expect(queued[0]?.text).toBe(answer);

    const usage = await embedded.db.aiUsage.findMany();
    expect(usage).toHaveLength(1);
    expect(usage[0]?.status).toBe('COMPLETE');
  });
});
