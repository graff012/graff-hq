import 'reflect-metadata';
import type { Update } from 'grammy/types';
import { Authorization } from '../src/auth/auth.js';
import { JsonLogger } from '../src/common/logger.js';
import { AiBudget } from '../src/llm/budget.js';
import { DisabledProvider } from '../src/llm/provider.js';
import { NoteService } from '../src/notes/notes.js';
import { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { TaskService } from '../src/tasks/tasks.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { Inbox } from '../src/telegram/inbox.js';
import { VOICE_PREFIX } from '../src/telegram/voice-format.js';
import type { VoiceService } from '../src/telegram/voice.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('voice message inbox', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  const config = makeConfig();
  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });
  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "OutboundMessage", "ExecutionRecord", "AiUsage", "TelegramPollingState", "User" CASCADE',
    );
  });
  afterAll(async () => {
    await embedded.close();
  });

  function update(id: number, sender = 123456789): Update {
    return {
      update_id: id,
      message: {
        message_id: id,
        date: Math.floor(Date.now() / 1000),
        from: { id: sender, is_bot: false, first_name: 'Test' },
        chat: { id: sender, type: 'private', first_name: 'Test' },
        voice: {
          file_id: 'test_voice_id',
          file_unique_id: 'unique',
          duration: 3,
          file_size: 1000,
        },
      },
    };
  }

  test('accepts a private owner voice, persists transcript and performs a validated text action once', async () => {
    const db = embedded.db;
    const auth = new Authorization(config);
    const inbox = new Inbox(db, auth, config);
    const tasks = new TaskService(auth);
    const logger = new JsonLogger();
    let calls = 0;
    const voice = {
      transcribe: async () => {
        calls++;
        return '/addtask Review the report';
      },
    } as unknown as VoiceService;
    const dispatcher = new Dispatcher(
      db,
      auth,
      tasks,
      new Orchestrator(
        config,
        db,
        auth,
        new AiBudget(db, config, logger),
        new DisabledProvider(),
        logger,
      ),
      inbox,
      logger,
      new ActionExecutor(
        tasks,
        new NoteService(auth),
        new ReminderService(auth, config, db),
      ),
      undefined,
      voice,
    );
    await inbox.ingest('bot', [update(1)]);
    const before = await db.telegramUpdate.findUniqueOrThrow({
      where: { key: 'bot:1' },
    });
    expect(before.text).toContain(VOICE_PREFIX);
    await dispatcher.process((await inbox.claim('bot'))!);
    const after = await db.telegramUpdate.findUniqueOrThrow({
      where: { key: 'bot:1' },
    });
    expect(after.text).toBe('/addtask Review the report');
    expect(after.status).toBe('SUCCEEDED');
    expect((await db.task.findFirstOrThrow()).title).toBe('Review the report');
    expect((await db.outboundMessage.findFirstOrThrow()).text).toContain(
      'Saved',
    );
    await inbox.ingest('bot', [update(1)]);
    expect(await inbox.claim('bot')).toBeNull();
    expect(calls).toBe(1);
    expect(await db.task.count()).toBe(1);
  });

  test('does not persist a voice from an unapproved user and does not retain forwarded voice metadata', async () => {
    const db = embedded.db;
    const inbox = new Inbox(db, new Authorization(config), config);
    const forwarded = update(2);
    if (forwarded.message)
      forwarded.message.forward_origin = {
        type: 'hidden_user',
        sender_user_name: 'Someone',
        date: 1,
      };
    await inbox.ingest('bot', [update(1, 999), forwarded]);
    expect(await db.telegramUpdate.count()).toBe(1);
    expect((await db.telegramUpdate.findFirstOrThrow()).text).toBe(
      '/unsupported',
    );
  });

  test('rate limiting stores no voice identifier for excess messages', async () => {
    const db = embedded.db;
    const inbox = new Inbox(db, new Authorization(config), config);
    await inbox.ingest(
      'bot',
      Array.from({ length: 21 }, (_, i) => update(i + 1)),
    );
    const limited = await db.telegramUpdate.findUniqueOrThrow({
      where: { key: 'bot:21' },
    });
    expect(limited.text).toBe('/rate-limited');
    expect(limited.text).not.toContain('test_voice_id');
  });
});
