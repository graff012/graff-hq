import 'reflect-metadata';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';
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

describe('task reopen and title edit', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  const config = makeConfig({ TELEGRAM_ALLOWED_USER_IDS: '123456789,999' });
  const auth = new Authorization(config);
  const tasks = new TaskService(auth);

  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });

  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "OutboundMessage", "TelegramUpdate", "ExecutionRecord", "User" CASCADE',
    );
  });

  afterAll(async () => {
    await embedded.close();
  });

  function setup(prepare?: (ctx: unknown, text: string) => Promise<unknown>) {
    const db = embedded.db;
    const inbox = new Inbox(db, auth, config);
    const orchestrator = {
      prepare:
        prepare ??
        (async (_ctx: unknown, text: string) => {
          if (text === 'Reopen task 1')
            return {
              kind: 'tool',
              action: { name: 'reopenTask', args: { number: 1 } },
            };
          if (text === 'Rename task 1 to Natural updated title')
            return {
              kind: 'tool',
              action: {
                name: 'editTask',
                args: { number: 1, title: 'Natural updated title' },
              },
            };
          return { kind: 'reply', text: 'Unhandled' };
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
    );
    const send = async (
      updateId: number,
      text: string,
      telegramId = 123456789,
    ) => {
      await inbox.ingest('task-bot', [
        {
          update_id: updateId,
          message: {
            message_id: updateId,
            date: Math.floor(Date.now() / 1000),
            from: { id: telegramId, is_bot: false, first_name: 'User' },
            chat: {
              id: telegramId,
              type: 'private' as const,
              first_name: 'User',
            },
            text,
          },
        },
      ]);
      await dispatcher.process((await inbox.claim('task-bot'))!);
      return (
        await db.outboundMessage.findUniqueOrThrow({
          where: { operationKey: `task-bot:${updateId}:reply:0` },
        })
      ).text;
    };
    return { db, send };
  }

  test('/addtask -> /done 1 -> /reopen 1 (idempotent) and /edittask preserves deadline and status', async () => {
    const { db, send } = setup();
    expect(await send(1, '/addtask Initial title')).toBe(
      'Saved #1: Initial title',
    );
    expect(await send(2, '/done 1')).toBe('Completed #1: Initial title');

    const dueDate = new Date('2026-12-20T00:00:00.000Z');
    await db.task.updateMany({
      where: { number: 1 },
      data: {
        dueKind: 'DATE',
        dueDate,
        dueTimezone: 'Asia/Tashkent',
      },
    });

    expect(await send(3, '/reopen 1')).toContain('Reopened #1: Initial title');
    expect(await send(4, '/reopen 1')).toContain('Reopened #1: Initial title');

    const reopened = await db.task.findFirstOrThrow({ where: { number: 1 } });
    expect(reopened.status).toBe('OPEN');

    const editedReply = await send(5, '/edittask 1 Updated title');
    expect(editedReply).toContain('Updated #1: Updated title');
    const updated = await db.task.findFirstOrThrow({ where: { number: 1 } });
    expect(updated.title).toBe('Updated title');
    expect(updated.status).toBe('OPEN');
    expect(updated.dueKind).toBe('DATE');
    expect(updated.dueDate?.toISOString()).toBe(dueDate.toISOString());

    await send(6, '/done 1');
    await send(7, '/edittask 1 Done renamed title');
    const doneUpdated = await db.task.findFirstOrThrow({
      where: { number: 1 },
    });
    expect(doneUpdated.title).toBe('Done renamed title');
    expect(doneUpdated.status).toBe('DONE');
    expect(doneUpdated.dueKind).toBe('DATE');
    expect(doneUpdated.dueDate?.toISOString()).toBe(dueDate.toISOString());
  });

  test('natural-language reopenTask and editTask execute via Dispatcher and ActionExecutor', async () => {
    const { db, send } = setup();
    await send(1, '/addtask Original task');
    await send(2, '/done 1');

    expect(await send(3, 'Reopen task 1')).toBe('Reopened #1: Original task');
    expect(
      (await db.task.findFirstOrThrow({ where: { number: 1 } })).status,
    ).toBe('OPEN');

    expect(await send(4, 'Rename task 1 to Natural updated title')).toBe(
      'Updated #1: Natural updated title',
    );
    expect(
      (await db.task.findFirstOrThrow({ where: { number: 1 } })).title,
    ).toBe('Natural updated title');
  });

  test('owner isolation prevents second allowlisted user from reopening or editing owner task', async () => {
    const { db, send } = setup();
    await send(1, '/addtask Owner secret task', 123456789);
    await send(2, '/done 1', 123456789);

    expect(await send(3, '/reopen 1', 999)).toContain('Task not found');
    expect(await send(4, '/edittask 1 Hijacked title', 999)).toContain(
      'Task not found',
    );

    const ownerTask = await db.task.findFirstOrThrow({ where: { number: 1 } });
    expect(ownerTask.status).toBe('DONE');
    expect(ownerTask.title).toBe('Owner secret task');
  });

  test('rejects invalid inputs for reopen and edittask', async () => {
    const { db, send } = setup();
    await send(1, '/addtask Valid task');

    expect(await send(2, '/reopen 999')).toContain('Task not found');
    expect(await send(3, '/edittask 999 Missing')).toContain('Task not found');
    expect(await send(4, '/edittask 1')).toContain(
      'Use /edittask <number> <new title>.',
    );
    expect(await send(5, `/edittask 1 ${'a'.repeat(301)}`)).toContain(
      'Task title must be 1–300 characters.',
    );
    expect(await send(6, '/edittask 1 Bad\u0007title')).toContain(
      'Task title must be 1–300 characters.',
    );

    const task = await db.task.findFirstOrThrow({ where: { number: 1 } });
    expect(task.title).toBe('Valid task');
  });

  test('transaction rollback leaves title and status unchanged', async () => {
    const owner = await embedded.db.user.create({
      data: { telegramId: '123456789' },
    });
    await embedded.db.$transaction(async (tx) => {
      await tasks.create(
        tx,
        {
          ownerId: owner.id,
          requestId: 'req-1',
          sourceKey: 'src-1',
          receivedAt: new Date(),
          timezone: 'Asia/Tashkent',
        },
        { title: 'Original title', description: null, dueExpression: null },
        { dueKind: 'NONE', dueDate: null, dueAt: null, dueTimezone: null },
      );
      await tasks.complete(tx, owner.id, 1);
    });

    await expect(
      embedded.db.$transaction(async (tx) => {
        await tasks.reopen(tx, owner.id, 1);
        await tasks.editTitle(tx, owner.id, 1, 'Rolled back title');
        throw new Error('FORCE_ROLLBACK');
      }),
    ).rejects.toThrow('FORCE_ROLLBACK');

    const task = await embedded.db.task.findFirstOrThrow({
      where: { ownerId: owner.id, number: 1 },
    });
    expect(task.status).toBe('DONE');
    expect(task.title).toBe('Original title');
  });
});
