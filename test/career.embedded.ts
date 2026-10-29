import 'reflect-metadata';
import type { Prisma } from '../src/generated/prisma/client.js';
import type { Database } from '../src/database/database.js';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';
import type { CareerService } from '../src/career/career.js';
import { CareerPreferenceService } from '../src/career/preferences.js';
import { Authorization } from '../src/auth/auth.js';
import { JsonLogger } from '../src/common/logger.js';
import { TaskService } from '../src/tasks/tasks.js';
import { NoteService } from '../src/notes/notes.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { Inbox } from '../src/telegram/inbox.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';
import { UserError } from '../src/common/errors.js';

test('vacancy requests run outside the reply transaction and persist the response', async () => {
  const embedded = await embeddedDatabase();
  try {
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
    const config = makeConfig();
    const auth = new Authorization(config);
    const tasks = new TaskService(auth);
    const inbox = new Inbox(db, auth, config);
    let reads = 0;
    const career = {
      prepare: async (_ctx: unknown, input: string) => {
        expect(depth).toBe(0);
        if (input === 'blocked')
          throw new UserError('CAREER_ACCESS', 'The provider rejected access.');
        expect(input).toBe('TypeScript');
        reads++;
        return {
          kind: 'reply',
          text: 'HeadHunter: example\nhttps://hh.uz/vacancy/123',
        };
      },
    } as unknown as CareerService;
    const orchestrator = {
      prepare: async () => ({
        kind: 'tool',
        action: { name: 'searchVacancies', args: { query: 'TypeScript' } },
      }),
    } as unknown as Orchestrator;
    const dispatcher = new Dispatcher(
      db,
      auth,
      tasks,
      orchestrator,
      inbox,
      new JsonLogger(),
      new ActionExecutor(
        tasks,
        new NoteService(auth),
        new ReminderService(auth, config, db),
      ),
      undefined,
      undefined,
      undefined,
      career,
      new CareerPreferenceService(auth),
    );
    await inbox.ingest('career-bot', [
      {
        update_id: 1,
        message: {
          message_id: 1,
          date: Math.floor(Date.now() / 1000),
          from: { id: 123456789, is_bot: false, first_name: 'Owner' },
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          text: '/jobs TypeScript',
        },
      },
    ]);
    await dispatcher.process((await inbox.claim('career-bot'))!);
    expect(reads).toBe(1);
    expect((await db.outboundMessage.findFirstOrThrow()).text).toContain(
      'https://hh.uz/vacancy/123',
    );
    await inbox.ingest('career-bot', [
      {
        update_id: 2,
        message: {
          message_id: 2,
          date: Math.floor(Date.now() / 1000),
          from: { id: 123456789, is_bot: false, first_name: 'Owner' },
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          text: '/jobs blocked',
        },
      },
    ]);
    await dispatcher.process((await inbox.claim('career-bot'))!);
    const denied = await db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: 'career-bot:2:reply:0' },
    });
    expect(denied.text).toBe('The provider rejected access.');
    await inbox.ingest('career-bot', [
      {
        update_id: 3,
        message: {
          message_id: 3,
          date: Math.floor(Date.now() / 1000),
          from: { id: 123456789, is_bot: false, first_name: 'Owner' },
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          text: 'Find TypeScript jobs',
        },
      },
    ]);
    await dispatcher.process((await inbox.claim('career-bot'))!);
    expect(reads).toBe(2);
    expect(
      (
        await db.outboundMessage.findUniqueOrThrow({
          where: { operationKey: 'career-bot:3:reply:0' },
        })
      ).text,
    ).toContain('https://hh.uz/vacancy/123');
    await inbox.ingest('career-bot', [
      {
        update_id: 4,
        message: {
          message_id: 4,
          date: Math.floor(Date.now() / 1000),
          from: { id: 123456789, is_bot: false, first_name: 'Owner' },
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          text: '/career skills TypeScript, SQL',
        },
      },
    ]);
    await dispatcher.process((await inbox.claim('career-bot'))!);
    expect(
      (
        await db.outboundMessage.findUniqueOrThrow({
          where: { operationKey: 'career-bot:4:reply:0' },
        })
      ).text,
    ).toContain('TypeScript, SQL');
  } finally {
    await embedded.close();
  }
});
