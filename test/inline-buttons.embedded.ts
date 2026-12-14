import 'reflect-metadata';
import { jest } from '@jest/globals';
import type { Update } from 'grammy/types';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';
import type { GoogleWorkSource } from '../src/work/google.js';
import { Authorization } from '../src/auth/auth.js';
import { HhAlertService } from '../src/career/hh-alerts.js';
import { CareerTrackingService } from '../src/career/tracking.js';
import { JsonLogger } from '../src/common/logger.js';
import { NoteService } from '../src/notes/notes.js';
import { CompoundPlanService } from '../src/productivity/compound-plan.js';
import { DeleteConfirmService } from '../src/productivity/delete-confirm.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { TaskService } from '../src/tasks/tasks.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { Inbox } from '../src/telegram/inbox.js';
import { Outbox } from '../src/telegram/outbox.js';
import { Retention } from '../src/telegram/retention.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

function gmailMessage(html: string, id = 'hh-btn-msg-1') {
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

describe('Telegram inline buttons (embedded PostgreSQL)', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  const botId = '123456';
  const ownerTelegramId = '123456789';
  const config = makeConfig({
    TELEGRAM_ALLOWED_USER_IDS: ownerTelegramId,
    TELEGRAM_BOT_TOKEN: `${botId}:ABCDEFGHIJKLMNOPQRSTUVWXYZ`,
    WORK_OWNER_TELEGRAM_ID: ownerTelegramId,
    HH_ALERTS_ENABLED: 'true',
    HH_ALERT_QUERY: 'from:(hh.ru OR hh.uz) newer_than:2d',
    GOOGLE_CLIENT_ID: 'client',
    GOOGLE_CLIENT_SECRET: 'secret',
    GOOGLE_TOKEN_KEY: 'ab'.repeat(32),
  });

  function buildHarness(google?: Partial<GoogleWorkSource>) {
    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const tasks = new TaskService(auth);
    const notes = new NoteService(auth);
    const reminders = new ReminderService(auth, config, embedded.db);
    const actions = new ActionExecutor(tasks, notes, reminders);
    const inbox = new Inbox(embedded.db, auth, config);
    const outbox = new Outbox(embedded.db, auth, logger, config);
    const retention = new Retention(embedded.db);
    const compoundPlan = new CompoundPlanService(auth, tasks, notes);
    const deleteConfirm = new DeleteConfirmService(auth, tasks, notes);
    const careerTracking = new CareerTrackingService(auth);
    const hhAlerts = new HhAlertService(
      config,
      embedded.db,
      auth,
      (google ?? {
        configured: jest.fn(async () => true),
        gmailMessages: jest.fn(async () => []),
      }) as unknown as GoogleWorkSource,
      logger,
    );
    const orchestrator = {
      prepare: jest.fn(),
    } as unknown as Orchestrator;
    const dispatcher = new Dispatcher(
      embedded.db,
      auth,
      tasks,
      orchestrator,
      inbox,
      logger,
      actions,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      careerTracking,
      compoundPlan,
      hhAlerts,
      deleteConfirm,
    );
    return {
      inbox,
      dispatcher,
      outbox,
      reminders,
      hhAlerts,
      retention,
    };
  }

  let updateCounter = 100;
  function messageUpdate(text: string, fromId = ownerTelegramId): Update {
    updateCounter += 1;
    return {
      update_id: updateCounter,
      message: {
        message_id: updateCounter,
        date: Math.floor(Date.now() / 1000),
        chat: { id: Number(fromId), type: 'private', first_name: 'Owner' },
        from: { id: Number(fromId), is_bot: false, first_name: 'Owner' },
        text,
      },
    };
  }

  function callbackUpdate(
    data: string,
    opts: {
      fromId?: string;
      chatId?: string;
      chatType?: 'private' | 'group';
    } = {},
  ): Update {
    updateCounter += 1;
    const fromId = opts.fromId ?? ownerTelegramId;
    const chatId = opts.chatId ?? fromId;
    const chatType = opts.chatType ?? 'private';
    return {
      update_id: updateCounter,
      callback_query: {
        id: `cb-${updateCounter}`,
        from: { id: Number(fromId), is_bot: false, first_name: 'User' },
        chat_instance: 'inst',
        data,
        message: {
          message_id: updateCounter,
          date: Math.floor(Date.now() / 1000),
          chat:
            chatType === 'private'
              ? { id: Number(chatId), type: 'private', first_name: 'User' }
              : { id: Number(chatId), type: 'group', title: 'Group' },
          text: 'Prompt',
        },
      },
    };
  }

  async function runUpdate(
    harness: ReturnType<typeof buildHarness>,
    update: Update,
  ): Promise<void> {
    await harness.inbox.ingest(botId, [update]);
    const key = await harness.inbox.claim(botId);
    if (key) await harness.dispatcher.process(key);
  }

  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });

  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "OutboundMessage", "TelegramUpdate", "TelegramPollingState", "ExecutionRecord", "PendingAction", "Task", "Note", "Reminder", "TrackedJob", "HhAlertMessage", "HhAlertVacancy", "User" CASCADE',
    );
  });

  afterAll(async () => {
    await embedded.close();
  });

  test('/plan and /deletetask attach Confirm/Cancel buttons; callback_query confirms or cancels', async () => {
    const harness = buildHarness();

    await runUpdate(
      harness,
      messageUpdate('/plan Buy milk | Remember oat milk'),
    );
    const planPending = await embedded.db.pendingAction.findFirstOrThrow();
    const planOutbound = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: `${botId}:${updateCounter}:reply:0` },
    });
    expect(planOutbound.buttons).toEqual([
      [
        { text: '✅ Confirm plan', data: `plan:ok:${planPending.id}` },
        { text: '❌ Cancel', data: 'plan:no' },
      ],
    ]);

    await runUpdate(harness, callbackUpdate(`plan:ok:${planPending.id}`));
    expect(await embedded.db.task.count()).toBe(1);
    expect(await embedded.db.note.count()).toBe(1);

    await runUpdate(harness, messageUpdate('/deletetask 1'));
    const delPending = await embedded.db.pendingAction.findFirstOrThrow();
    const delOutbound = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: `${botId}:${updateCounter}:reply:0` },
    });
    expect(delOutbound.buttons).toEqual([
      [
        { text: '🗑 Confirm delete', data: `del:ok:${delPending.id}` },
        { text: '❌ Cancel', data: 'del:no' },
      ],
    ]);

    await runUpdate(harness, callbackUpdate('del:no'));
    expect(await embedded.db.task.count()).toBe(1);
    expect(await embedded.db.pendingAction.count()).toBe(0);

    await runUpdate(harness, messageUpdate('/deletetask 1'));
    const delPending2 = await embedded.db.pendingAction.findFirstOrThrow();
    await runUpdate(harness, callbackUpdate(`del:ok:${delPending2.id}`));
    expect(await embedded.db.task.count()).toBe(0);
  });

  test('/tasks attaches completion and pagination buttons; tapping task:done:1 completes task', async () => {
    const harness = buildHarness();
    for (let i = 1; i <= 11; i++) {
      await runUpdate(harness, messageUpdate(`/addtask Task ${i}`));
    }

    await runUpdate(harness, messageUpdate('/tasks'));
    const listOutbound = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: `${botId}:${updateCounter}:reply:0` },
    });
    expect(listOutbound.buttons).toEqual([
      [
        { text: '✓ #1', data: 'task:done:1' },
        { text: '✓ #2', data: 'task:done:2' },
        { text: '✓ #3', data: 'task:done:3' },
      ],
      [
        { text: '✓ #4', data: 'task:done:4' },
        { text: '✓ #5', data: 'task:done:5' },
        { text: '✓ #6', data: 'task:done:6' },
      ],
      [{ text: 'Next page →', data: 'tasks:open:2' }],
    ]);

    await runUpdate(harness, callbackUpdate('task:done:1'));
    const task1 = await embedded.db.task.findFirstOrThrow({
      where: { number: 1 },
    });
    expect(task1.status).toBe('DONE');
  });

  test('ReminderService.materialize attaches Snooze buttons; rem:snooze:1:1h creates snoozed reminder', async () => {
    const harness = buildHarness();
    const owner = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId, timezone: 'Asia/Tashkent' },
    });
    const receivedAt = new Date();
    const dueAt = new Date(receivedAt.getTime() + 3600 * 1000);
    const reminder = await embedded.db.$transaction((tx) =>
      harness.reminders.create(
        tx,
        {
          ownerId: owner.id,
          requestId: 'rem-1',
          sourceKey: 'rem-1',
          receivedAt,
          timezone: 'Asia/Tashkent',
        },
        { dueExpression: 'in 1 hour', message: 'Standup' },
        { botId, chatId: ownerTelegramId },
      ),
    );
    await embedded.db.reminder.update({
      where: { id: reminder.id },
      data: { dueAt },
    });
    const materialized = await harness.reminders.materialize(
      reminder.id,
      new Date(dueAt.getTime() + 5000),
    );
    expect(materialized).toBe(true);

    const outbound = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: `reminder:${reminder.id}` },
    });
    expect(outbound.buttons).toEqual([
      [
        { text: '⏰ Snooze 1h', data: 'rem:snooze:1:1h' },
        { text: '🌅 Tomorrow 09:00', data: 'rem:snooze:1:tmrw9' },
      ],
    ]);

    await runUpdate(harness, callbackUpdate('rem:snooze:1:1h'));
    const snoozed = await embedded.db.reminder.findFirstOrThrow({
      where: { number: 2 },
    });
    expect(snoozed.message).toBe('Standup');
    expect(snoozed.recurrence).toBeNull();
    const snoozeUpdate = await embedded.db.telegramUpdate.findUniqueOrThrow({
      where: { key: `${botId}:${updateCounter}` },
    });
    expect(snoozed.dueAt.getTime()).toBe(
      snoozeUpdate.receivedAt.getTime() + 3600 * 1000,
    );
  });

  test('HhAlertService.scan attaches Save buttons; hh:save:111:uz tracks vacancy', async () => {
    const harness = buildHarness({
      configured: jest.fn(async () => true),
      gmailMessages: jest.fn(async () => [
        gmailMessage(
          '<a href="https://hh.uz/vacancy/111?from=email">Backend Engineer</a>',
        ),
      ]),
    });
    await embedded.db.user.create({
      data: { telegramId: ownerTelegramId, timezone: 'Asia/Tashkent' },
    });

    const summary = await harness.hhAlerts.scan();
    expect(summary).toContain('Queued 1 new HH vacancy notification');

    const outbound = await embedded.db.outboundMessage.findFirstOrThrow();
    expect(outbound.buttons).toEqual([
      [{ text: '💾 Save #1', data: 'hh:save:111:uz' }],
    ]);

    await runUpdate(harness, callbackUpdate('hh:save:111:uz'));
    const tracked = await embedded.db.trackedJob.findFirstOrThrow();
    expect(tracked.vacancyId).toBe('111');
    expect(tracked.sourceUrl).toBe('https://hh.uz/vacancy/111');
  });

  test('security, Outbox delivery, and Retention cleanup', async () => {
    const harness = buildHarness();
    await embedded.db.user.create({
      data: { telegramId: ownerTelegramId, timezone: 'Asia/Tashkent' },
    });

    // Unauthorized user & group chat callback queries are ignored
    await harness.inbox.ingest(botId, [
      callbackUpdate('task:done:1', { fromId: '999999' }),
      callbackUpdate('task:done:1', {
        fromId: ownerTelegramId,
        chatId: '-100123',
        chatType: 'group',
      }),
    ]);
    expect(await embedded.db.telegramUpdate.count()).toBe(0);

    // Invalid callback data never runs commands (maps to /unsupported)
    await harness.inbox.ingest(botId, [
      callbackUpdate('/done 1; DROP TABLE "Task"'),
    ]);
    const invalidUpdate = await embedded.db.telegramUpdate.findFirstOrThrow();
    expect(invalidUpdate.text).toBe('/unsupported');
    await harness.dispatcher.process((await harness.inbox.claim(botId))!);

    // Outbox.deliverOne passes parsed buttons to send
    await runUpdate(harness, messageUpdate('/plan Ship feature | Write docs'));
    const send = jest.fn(async () => undefined);
    // First outbox item is the /unsupported reply (no buttons), second is /plan (with buttons)
    expect(await harness.outbox.deliverOne(botId, send)).toBe(true);
    expect(await harness.outbox.deliverOne(botId, send)).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    const secondCall = send.mock.calls[1] as unknown[];
    expect(secondCall[2]).toEqual([
      [
        {
          text: '✅ Confirm plan',
          data: expect.stringMatching(/^plan:ok:/),
        },
        { text: '❌ Cancel', data: 'plan:no' },
      ],
    ]);

    // Retention.clean() clears buttons after 7 days
    await embedded.db.outboundMessage.updateMany({
      data: { createdAt: new Date(Date.now() - 8 * 86400000) },
    });
    await harness.retention.clean();
    const rows = await embedded.db.outboundMessage.findMany();
    expect(rows.every((r) => r.text === null && r.buttons === null)).toBe(true);
  });
});
