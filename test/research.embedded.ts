import 'reflect-metadata';
import { Authorization } from '../src/auth/auth.js';
import { ResearchService } from '../src/research/research.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';
import { Inbox } from '../src/telegram/inbox.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { TaskService } from '../src/tasks/tasks.js';
import { NoteService } from '../src/notes/notes.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { JsonLogger } from '../src/common/logger.js';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';

describe('research storage', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  let ownerId: string;
  let otherId: string;
  const config = makeConfig({ TELEGRAM_ALLOWED_USER_IDS: '123456789,999' });
  const service = new ResearchService(new Authorization(config));
  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });
  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
    ownerId = (
      await embedded.db.user.create({ data: { telegramId: '123456789' } })
    ).id;
    otherId = (await embedded.db.user.create({ data: { telegramId: '999' } }))
      .id;
  });
  afterAll(async () => {
    await embedded.close();
  });
  function context(owner: string, requestId: string) {
    return {
      ownerId: owner,
      requestId,
      sourceKey: requestId,
      receivedAt: new Date(),
      timezone: 'Asia/Tashkent',
    };
  }

  test('deduplicates canonical links per owner, preserves the first note and keeps searches private', async () => {
    const first = await embedded.db.$transaction((tx) =>
      service.add(tx, context(ownerId, 'one'), {
        url: 'https://example.com/article?utm_source=a',
        note: 'Read this paper',
      }),
    );
    const duplicate = await embedded.db.$transaction((tx) =>
      service.add(tx, context(ownerId, 'two'), {
        url: 'https://EXAMPLE.com/article?utm_source=b',
        note: 'Different note',
      }),
    );
    const other = await embedded.db.$transaction((tx) =>
      service.add(tx, context(otherId, 'three'), {
        url: 'https://example.com/article',
        note: 'Private to other owner',
      }),
    );
    expect(first.created).toBe(true);
    expect(duplicate.created).toBe(false);
    expect(duplicate.item.id).toBe(first.item.id);
    expect(duplicate.item.note).toBe('Read this paper');
    expect(other.created).toBe(true);
    expect(other.item.number).toBe(1);
    const results = await embedded.db.$transaction((tx) =>
      service.search(tx, ownerId, { query: 'paper', page: 1, number: null }),
    );
    expect(results.map((item) => item.id)).toEqual([first.item.id]);
    expect(
      await embedded.db.$transaction((tx) =>
        service.search(tx, ownerId, {
          query: 'other owner',
          page: 1,
          number: null,
        }),
      ),
    ).toHaveLength(0);
  });

  test('replays a request without a second write and rejects inactive accounts', async () => {
    const first = await embedded.db.$transaction((tx) =>
      service.add(tx, context(ownerId, 'same'), {
        url: 'https://example.com/one',
        note: '',
      }),
    );
    const replay = await embedded.db.$transaction((tx) =>
      service.add(tx, context(ownerId, 'same'), {
        url: 'https://example.com/two',
        note: '',
      }),
    );
    expect(replay.item.id).toBe(first.item.id);
    expect(await embedded.db.researchItem.count()).toBe(1);
    await embedded.db.user.update({
      where: { id: ownerId },
      data: { active: false },
    });
    await expect(
      embedded.db.$transaction((tx) =>
        service.search(tx, ownerId, { query: '', page: 1, number: null }),
      ),
    ).rejects.toThrow('FORBIDDEN');
  });

  test('Telegram commands save and list an owner-scoped link', async () => {
    const auth = new Authorization(config);
    const tasks = new TaskService(auth);
    const inbox = new Inbox(embedded.db, auth, config);
    const dispatcher = new Dispatcher(
      embedded.db,
      auth,
      tasks,
      {} as Orchestrator,
      inbox,
      new JsonLogger(),
      new ActionExecutor(
        tasks,
        new NoteService(auth),
        new ReminderService(auth, config, embedded.db),
      ),
      undefined,
      undefined,
      service,
    );
    const update = (id: number, text: string) => ({
      update_id: id,
      message: {
        message_id: id,
        date: Math.floor(Date.now() / 1000),
        from: { id: 123456789, is_bot: false, first_name: 'Owner' },
        chat: { id: 123456789, type: 'private' as const, first_name: 'Owner' },
        text,
      },
    });
    await inbox.ingest('research-bot', [
      update(1, '/research add https://example.com/article My research note'),
    ]);
    await dispatcher.process((await inbox.claim('research-bot'))!);
    await inbox.ingest('research-bot', [update(2, '/news')]);
    await dispatcher.process((await inbox.claim('research-bot'))!);
    const reply = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: 'research-bot:2:reply:0' },
    });
    expect(reply.text).toContain('https://example.com/article');
    expect(reply.text).toContain('Your note: My research note');
  });

  test('natural-language research tools reach the same owner-scoped storage', async () => {
    const auth = new Authorization(config);
    const tasks = new TaskService(auth);
    const inbox = new Inbox(embedded.db, auth, config);
    const interpreter = {
      prepare: async (_ctx: unknown, text: string) =>
        text.startsWith('Save')
          ? {
              kind: 'tool',
              action: {
                name: 'saveResearch',
                args: { url: 'https://example.com/idea', note: 'my idea' },
              },
            }
          : {
              kind: 'tool',
              action: {
                name: 'searchResearch',
                args: { query: '', page: 1, number: null },
              },
            },
    } as unknown as Orchestrator;
    const dispatcher = new Dispatcher(
      embedded.db,
      auth,
      tasks,
      interpreter,
      inbox,
      new JsonLogger(),
      new ActionExecutor(
        tasks,
        new NoteService(auth),
        new ReminderService(auth, config, embedded.db),
      ),
      undefined,
      undefined,
      service,
    );
    const update = (id: number, text: string) => ({
      update_id: id,
      message: {
        message_id: id,
        date: Math.floor(Date.now() / 1000),
        from: { id: 123456789, is_bot: false, first_name: 'Owner' },
        chat: { id: 123456789, type: 'private' as const, first_name: 'Owner' },
        text,
      },
    });
    await inbox.ingest('natural-research-bot', [
      update(1, 'Save https://example.com/idea my idea'),
    ]);
    await dispatcher.process((await inbox.claim('natural-research-bot'))!);
    await inbox.ingest('natural-research-bot', [update(2, 'Show my research')]);
    await dispatcher.process((await inbox.claim('natural-research-bot'))!);
    const reply = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: 'natural-research-bot:2:reply:0' },
    });
    expect(reply.text).toContain('https://example.com/idea');
    expect(reply.text).toContain('Your note: my idea');
  });
});
