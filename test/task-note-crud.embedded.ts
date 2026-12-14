import 'reflect-metadata';
import { Authorization } from '../src/auth/auth.js';
import { JsonLogger } from '../src/common/logger.js';
import type { Database } from '../src/database/database.js';
import { NoteService } from '../src/notes/notes.js';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { DeleteConfirmService } from '../src/productivity/delete-confirm.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { TaskService } from '../src/tasks/tasks.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { Inbox } from '../src/telegram/inbox.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('task deadline editing, note editing/appending, and confirmed deletion', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  let ownerId: string;
  let otherId: string;
  let inbox: Inbox;
  let dispatcher: Dispatcher;
  let auth: Authorization;
  let tasks: TaskService;
  let notes: NoteService;
  let deleteConfirm: DeleteConfirmService;
  let nextAction:
    | {
        name: 'editTaskDue';
        args: { number: number; dueExpression: string | null };
      }
    | { name: 'appendNote'; args: { number: number; content: string } }
    | {
        name: 'proposeDelete';
        args: { entity: 'task' | 'note'; number: number };
      }
    | null = null;

  const config = makeConfig({ TELEGRAM_ALLOWED_USER_IDS: '123456789,999' });

  const send = async (
    updateId: number,
    text: string,
    telegramId = 123456789,
  ): Promise<string> => {
    const botId = 'crud-bot';
    await inbox.ingest(botId, [
      {
        update_id: updateId,
        message: {
          message_id: updateId,
          date: Math.floor(Date.now() / 1000),
          from: { id: telegramId, is_bot: false, first_name: 'User' },
          chat: { id: telegramId, type: 'private', first_name: 'User' },
          text,
        },
      },
    ]);
    await dispatcher.process((await inbox.claim(botId))!);
    return (
      (
        await embedded.db.outboundMessage.findUniqueOrThrow({
          where: { operationKey: `${botId}:${updateId}:reply:0` },
        })
      ).text ?? ''
    );
  };

  beforeAll(async () => {
    embedded = await embeddedDatabase();
    auth = new Authorization(config);
    tasks = new TaskService(auth);
    notes = new NoteService(auth);
    deleteConfirm = new DeleteConfirmService(auth, tasks, notes);
    inbox = new Inbox(embedded.db as unknown as Database, auth, config);
    const orchestrator = {
      prepare: async () =>
        nextAction
          ? { kind: 'tool' as const, action: nextAction }
          : { kind: 'reply' as const, text: 'No action prepared.' },
    } as unknown as Orchestrator;
    dispatcher = new Dispatcher(
      embedded.db as unknown as Database,
      auth,
      tasks,
      orchestrator,
      inbox,
      new JsonLogger(),
      new ActionExecutor(
        tasks,
        notes,
        new ReminderService(auth, config, embedded.db as unknown as Database),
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
      deleteConfirm,
    );
  });

  beforeEach(async () => {
    nextAction = null;
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "OutboundMessage", "TelegramUpdate", "ExecutionRecord", "PendingAction", "User" CASCADE',
    );
    ownerId = (
      await embedded.db.user.create({ data: { telegramId: '123456789' } })
    ).id;
    otherId = (await embedded.db.user.create({ data: { telegramId: '999' } }))
      .id;
  });

  afterAll(async () => {
    await embedded.close();
  });

  test('/editdue sets date-only, timed, clears with none, and rejects ambiguous dates', async () => {
    await send(1, '/addtask Prepare tax report');
    const dateReply = await send(2, '/editdue 1 tomorrow');
    expect(dateReply).toContain('Updated #1: Prepare tax report');
    let task = await embedded.db.task.findUniqueOrThrow({
      where: { ownerId_number: { ownerId, number: 1 } },
    });
    expect(task.dueKind).toBe('DATE');
    expect(task.dueAt).toBeNull();

    const timeReply = await send(3, '/editdue 1 tomorrow 14:00');
    expect(timeReply).toContain('Updated #1: Prepare tax report');
    task = await embedded.db.task.findUniqueOrThrow({
      where: { ownerId_number: { ownerId, number: 1 } },
    });
    expect(task.dueKind).toBe('TIME');
    expect(task.dueAt).not.toBeNull();

    const clearReply = await send(4, '/editdue 1 none');
    expect(clearReply).toBe('Updated #1: Prepare tax report (no deadline)');
    task = await embedded.db.task.findUniqueOrThrow({
      where: { ownerId_number: { ownerId, number: 1 } },
    });
    expect(task.dueKind).toBe('NONE');
    expect(task.dueDate).toBeNull();
    expect(task.dueAt).toBeNull();

    const badReply = await send(5, '/editdue 1 nextish');
    expect(badReply).toContain('today, tomorrow, a weekday, or YYYY-MM-DD');
    task = await embedded.db.task.findUniqueOrThrow({
      where: { ownerId_number: { ownerId, number: 1 } },
    });
    expect(task.dueKind).toBe('NONE');
  });

  test('/editnote and /appendnote update content, preserve title on append, and enforce 4,000-char limit', async () => {
    await send(1, '/note Initial line');
    const editReply = await send(2, '/editnote 1 Updated title\nBody line');
    expect(editReply).toBe('Updated note #1: Updated title');
    let note = await embedded.db.note.findUniqueOrThrow({
      where: { ownerId_number: { ownerId, number: 1 } },
    });
    expect(note.title).toBe('Updated title');
    expect(note.content).toBe('Updated title\nBody line');

    const appendReply = await send(3, '/appendnote 1 Extra details');
    expect(appendReply).toBe('Appended to note #1: Updated title');
    note = await embedded.db.note.findUniqueOrThrow({
      where: { ownerId_number: { ownerId, number: 1 } },
    });
    expect(note.title).toBe('Updated title');
    expect(note.content).toBe('Updated title\nBody line\nExtra details');

    const longText = 'x'.repeat(3980);
    const tooLongReply = await send(4, `/appendnote 1 ${longText}`);
    expect(tooLongReply).toContain('4,000-character note limit');
    note = await embedded.db.note.findUniqueOrThrow({
      where: { ownerId_number: { ownerId, number: 1 } },
    });
    expect(note.content).toBe('Updated title\nBody line\nExtra details');
  });

  test('/deletetask and /deletenote require /confirmdelete, and /cancel keeps the item', async () => {
    await send(1, '/addtask Delete me');
    await send(2, '/note Delete note');

    const askTask = await send(3, '/deletetask 1');
    const taskConfirmId = /\/confirmdelete ([\w-]+)/.exec(askTask)?.[1];
    expect(taskConfirmId).toBeDefined();
    expect(await embedded.db.task.count({ where: { ownerId } })).toBe(1);

    const cancelReply = await send(4, '/cancel');
    expect(cancelReply).toBe('Clarification cancelled.');
    expect(await embedded.db.task.count({ where: { ownerId } })).toBe(1);
    const staleConfirm = await send(5, `/confirmdelete ${taskConfirmId}`);
    expect(staleConfirm).toContain('unavailable');

    const askTaskAgain = await send(6, '/deletetask 1');
    const taskConfirmId2 = /\/confirmdelete ([\w-]+)/.exec(askTaskAgain)?.[1];
    expect(taskConfirmId2).toBeDefined();
    const deletedTaskReply = await send(7, `/confirmdelete ${taskConfirmId2}`);
    expect(deletedTaskReply).toBe('Deleted task #1: Delete me');
    expect(await embedded.db.task.count({ where: { ownerId } })).toBe(0);

    const askNote = await send(8, '/deletenote 1');
    const noteConfirmId = /\/confirmdelete ([\w-]+)/.exec(askNote)?.[1];
    expect(noteConfirmId).toBeDefined();
    expect(await embedded.db.note.count({ where: { ownerId } })).toBe(1);
    const deletedNoteReply = await send(9, `/confirmdelete ${noteConfirmId}`);
    expect(deletedNoteReply).toBe('Deleted note #1: Delete note');
    expect(await embedded.db.note.count({ where: { ownerId } })).toBe(0);
  });

  test('natural-language editTaskDue, appendNote, and proposeDelete work via Dispatcher', async () => {
    await send(1, '/addtask Ship release');
    await send(2, '/note Release checklist');

    nextAction = {
      name: 'editTaskDue',
      args: { number: 1, dueExpression: 'tomorrow 14:00' },
    };
    const dueReply = await send(3, 'Move task 1 to tomorrow 14:00');
    expect(dueReply).toContain('Updated #1: Ship release');
    const task = await embedded.db.task.findUniqueOrThrow({
      where: { ownerId_number: { ownerId, number: 1 } },
    });
    expect(task.dueKind).toBe('TIME');

    nextAction = {
      name: 'appendNote',
      args: { number: 1, content: 'Run smoke tests' },
    };
    const appendReply = await send(4, 'Append to note 1: Run smoke tests');
    expect(appendReply).toBe('Appended to note #1: Release checklist');

    nextAction = {
      name: 'proposeDelete',
      args: { entity: 'task', number: 1 },
    };
    const deleteProposal = await send(5, 'Delete task 1');
    const confirmId = /\/confirmdelete ([\w-]+)/.exec(deleteProposal)?.[1];
    expect(confirmId).toBeDefined();
    expect(await embedded.db.task.count({ where: { ownerId } })).toBe(1);
    expect(await send(6, `/confirmdelete ${confirmId}`)).toBe(
      'Deleted task #1: Ship release',
    );
    expect(await embedded.db.task.count({ where: { ownerId } })).toBe(0);
  });

  test('owner isolation prevents second allowlisted user from modifying or confirming another owner items', async () => {
    await send(1, '/addtask Private task', 123456789);
    await send(2, '/note Private note', 123456789);
    const ask = await send(3, '/deletetask 1', 123456789);
    const confirmId = /\/confirmdelete ([\w-]+)/.exec(ask)?.[1];
    expect(confirmId).toBeDefined();

    expect(await send(4, '/editdue 1 tomorrow', 999)).toContain(
      'Task not found',
    );
    expect(await send(5, '/editnote 1 Hijack', 999)).toContain(
      'Note not found',
    );
    expect(await send(6, '/appendnote 1 Hijack', 999)).toContain(
      'Note not found',
    );
    expect(await send(7, '/deletetask 1', 999)).toContain('Task not found');
    expect(await send(8, `/confirmdelete ${confirmId}`, 999)).toContain(
      'unavailable',
    );

    expect(await embedded.db.task.count({ where: { ownerId } })).toBe(1);
    expect(await embedded.db.note.count({ where: { ownerId } })).toBe(1);
    expect(await embedded.db.task.count({ where: { ownerId: otherId } })).toBe(
      0,
    );
  });

  test('transaction rollback preserves PendingAction when deletion fails inside savepoint', async () => {
    await send(1, '/addtask Rollback task');
    const ask = await send(2, '/deletetask 1');
    const confirmId = /\/confirmdelete ([\w-]+)/.exec(ask)?.[1];
    expect(confirmId).toBeDefined();

    const failingTasks = {
      delete: async () => {
        throw new Error('DB_WRITE_ERROR');
      },
    } as unknown as TaskService;
    const failingConfirm = new DeleteConfirmService(auth, failingTasks, notes);

    await expect(
      embedded.db.$transaction((tx) =>
        failingConfirm.confirm(
          tx,
          {
            ownerId,
            requestId: 'rollback-test',
            sourceKey: 'rollback-test',
            receivedAt: new Date(),
            timezone: 'Asia/Tashkent',
          },
          confirmId!,
        ),
      ),
    ).rejects.toThrow('DB_WRITE_ERROR');

    expect(await embedded.db.task.count({ where: { ownerId } })).toBe(1);
    expect(await embedded.db.pendingAction.count({ where: { ownerId } })).toBe(
      1,
    );
  });
});
