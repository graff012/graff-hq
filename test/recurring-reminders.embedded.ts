import 'reflect-metadata';
import { DateTime } from 'luxon';
import { Authorization } from '../src/auth/auth.js';
import { JsonLogger } from '../src/common/logger.js';
import { ReminderService } from '../src/reminders/reminders.js';
import {
  nextRecurrence,
  parseRecurrence,
} from '../src/reminders/recurrence.js';
import { Outbox } from '../src/telegram/outbox.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

const local = (iso: string, zone: string) =>
  DateTime.fromISO(iso, { zone }).toJSDate();

describe('recurring reminder calendar rules', () => {
  test('daily and weekly times use the owner timezone and a future slot', () => {
    const now = new Date('2026-10-27T05:00:00Z');
    expect(
      parseRecurrence(
        'every day at 09:00',
        now,
        'Asia/Tashkent',
        now,
      )?.dueAt.toISOString(),
    ).toBe('2026-10-28T04:00:00.000Z');
    expect(
      parseRecurrence(
        'every Monday at 9am',
        now,
        'Asia/Tashkent',
        now,
      )?.dueAt.toISOString(),
    ).toBe('2026-11-02T04:00:00.000Z');
    expect(
      parseRecurrence(
        'daily 9pm',
        now,
        'Asia/Tashkent',
        now,
      )?.dueAt.toISOString(),
    ).toBe('2026-10-27T16:00:00.000Z');
    expect(() =>
      parseRecurrence('every other day at 9am', now, 'Asia/Tashkent', now),
    ).toThrow('INVALID_RECURRENCE');
    expect(() =>
      parseRecurrence('every day at 25:00', now, 'Asia/Tashkent', now),
    ).toThrow('INVALID_RECURRENCE');
  });
  test('coalesces missed days and restores intended local clock time after a DST gap', () => {
    const recurrence = {
      recurrence: 'DAILY' as const,
      recurrenceHour: 2,
      recurrenceMinute: 30,
    };
    const first = local('2026-03-07T02:30', 'America/New_York');
    const gap = nextRecurrence(first, 'America/New_York', recurrence, first);
    expect(
      DateTime.fromJSDate(gap, { zone: 'America/New_York' }).toFormat(
        'yyyy-MM-dd HH:mm',
      ),
    ).toBe('2026-03-08 03:30');
    const afterGap = nextRecurrence(gap, 'America/New_York', recurrence, gap);
    expect(
      DateTime.fromJSDate(afterGap, { zone: 'America/New_York' }).toFormat(
        'yyyy-MM-dd HH:mm',
      ),
    ).toBe('2026-03-09 02:30');
    const recovered = nextRecurrence(
      first,
      'America/New_York',
      recurrence,
      local('2026-03-20T12:00', 'America/New_York'),
    );
    expect(
      DateTime.fromJSDate(recovered, { zone: 'America/New_York' }).toFormat(
        'yyyy-MM-dd HH:mm',
      ),
    ).toBe('2026-03-21 02:30');
  });
});

describe('durable recurring reminder delivery', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  let ownerId: string;
  const config = makeConfig({ TELEGRAM_ALLOWED_USER_IDS: '123456789' });
  const auth = new Authorization(config);
  const logger = new JsonLogger();
  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });
  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "OutboundMessage", "User" CASCADE',
    );
    ownerId = (
      await embedded.db.user.create({ data: { telegramId: '123456789' } })
    ).id;
  });
  afterAll(async () => {
    await embedded.close();
  });
  async function scheduled() {
    const service = new ReminderService(auth, config, embedded.db);
    const reminder = await embedded.db.$transaction((tx) =>
      service.create(
        tx,
        {
          ownerId,
          requestId: 'repeat-request',
          sourceKey: 'repeat-request',
          receivedAt: new Date(),
          timezone: 'Asia/Tashkent',
        },
        { message: 'review work', dueExpression: 'every day at 09:00' },
        { botId: 'bot', chatId: '123456789' },
      ),
    );
    const dueAt = DateTime.now()
      .setZone('Asia/Tashkent')
      .minus({ days: 3 })
      .set({ hour: 9, minute: 0, second: 0, millisecond: 0 })
      .toJSDate();
    await embedded.db.reminder.update({
      where: { id: reminder.id },
      data: { dueAt },
    });
    return { service, reminder };
  }
  test('advances after delivery, persists each occurrence, and skips missed dates', async () => {
    const { service, reminder } = await scheduled();
    expect(await service.materialize(reminder.id)).toBe(true);
    expect(await service.materialize(reminder.id)).toBe(false);
    const outbox = new Outbox(embedded.db, auth, logger, config);
    const delivered: string[] = [];
    await outbox.deliverOne('bot', async (_chat, text) => {
      delivered.push(text);
    });
    const advanced = await embedded.db.reminder.findUniqueOrThrow({
      where: { id: reminder.id },
    });
    expect(advanced.status).toBe('SCHEDULED');
    expect(advanced.dueAt.getTime()).toBeGreaterThan(Date.now());
    expect(
      DateTime.fromJSDate(advanced.dueAt, { zone: 'Asia/Tashkent' }).toFormat(
        'HH:mm',
      ),
    ).toBe('09:00');
    expect(delivered).toHaveLength(1);
    expect(
      await embedded.db.outboundMessage.count({
        where: { reminderId: reminder.id },
      }),
    ).toBe(1);
    // Simulate reaching the next slot without waiting for a day.
    const next = new Date(Date.now() - 1000);
    await embedded.db.reminder.update({
      where: { id: reminder.id },
      data: { dueAt: next },
    });
    await service.materialize(reminder.id);
    expect(
      await embedded.db.outboundMessage.count({
        where: { reminderId: reminder.id },
      }),
    ).toBe(2);
    await outbox.deliverOne('bot', async (_chat, text) => {
      delivered.push(text);
    });
    expect(delivered).toHaveLength(2);
  });
  test('cancel during an in-flight occurrence prevents all future occurrences', async () => {
    const { service, reminder } = await scheduled();
    await service.materialize(reminder.id);
    let started!: () => void;
    let finish!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const finishPromise = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const delivery = new Outbox(embedded.db, auth, logger, config).deliverOne(
      'bot',
      async () => {
        started();
        await finishPromise;
      },
    );
    await startedPromise;
    const cancelled = await embedded.db.$transaction((tx) =>
      service.cancel(tx, ownerId, reminder.number),
    );
    expect(cancelled.status).toBe('CANCELLED');
    finish();
    await delivery;
    expect(
      (
        await embedded.db.reminder.findUniqueOrThrow({
          where: { id: reminder.id },
        })
      ).status,
    ).toBe('CANCELLED');
    expect(await service.materialize(reminder.id)).toBe(false);
  });
  test('cancelling a queued recurring occurrence prevents delivery and future occurrences', async () => {
    const { service, reminder } = await scheduled();
    await service.materialize(reminder.id);
    await embedded.db.$transaction((tx) =>
      service.cancel(tx, ownerId, reminder.number),
    );
    let delivered = false;
    await new Outbox(embedded.db, auth, logger, config).deliverOne(
      'bot',
      async () => {
        delivered = true;
      },
    );
    expect(delivered).toBe(false);
    expect(
      (
        await embedded.db.reminder.findUniqueOrThrow({
          where: { id: reminder.id },
        })
      ).status,
    ).toBe('CANCELLED');
  });

  test('a transient send failure after cancellation cannot schedule a retry', async () => {
    const { service, reminder } = await scheduled();
    await service.materialize(reminder.id);
    let started!: () => void;
    let finish!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const finishPromise = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const outbox = new Outbox(embedded.db, auth, logger, config);
    const delivery = outbox.deliverOne('bot', async () => {
      started();
      await finishPromise;
      throw new Error('network failed');
    });
    await startedPromise;
    await embedded.db.$transaction((tx) =>
      service.cancel(tx, ownerId, reminder.number),
    );
    finish();
    await delivery;
    expect(
      (
        await embedded.db.outboundMessage.findFirstOrThrow({
          where: { reminderId: reminder.id },
        })
      ).status,
    ).toBe('FAILED');
    let retries = 0;
    await outbox.deliverOne('bot', async () => {
      retries++;
    });
    expect(retries).toBe(0);
  });

  test('an abandoned delivery lease is not retried after cancellation', async () => {
    const { service, reminder } = await scheduled();
    await service.materialize(reminder.id);
    await embedded.db.outboundMessage.updateMany({
      where: { reminderId: reminder.id },
      data: {
        status: 'PROCESSING',
        leaseToken: 'abandoned',
        leaseUntil: new Date(0),
      },
    });
    await embedded.db.$transaction((tx) =>
      service.cancel(tx, ownerId, reminder.number),
    );
    let retries = 0;
    await new Outbox(embedded.db, auth, logger, config).deliverOne(
      'bot',
      async () => {
        retries++;
      },
    );
    expect(retries).toBe(0);
    expect(
      (
        await embedded.db.outboundMessage.findFirstOrThrow({
          where: { reminderId: reminder.id },
        })
      ).status,
    ).toBe('FAILED');
  });
});
