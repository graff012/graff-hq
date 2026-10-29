import { randomUUID, randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Queue } from 'bullmq';
import { Database } from '../src/database/database.js';
import { Authorization } from '../src/auth/auth.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { ReminderScheduler, redisOptions } from '../src/reminders/scheduler.js';
import { Outbox } from '../src/telegram/outbox.js';
import { JsonLogger } from '../src/common/logger.js';
import { makeConfig } from './helpers.js';

test('real Redis delayed jobs recover from queue loss and create one durable notification', async () => {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  const redisUrl = process.env.TEST_REDIS_URL;
  if (
    !databaseUrl ||
    !new URL(databaseUrl).pathname.startsWith('/graffhq_test') ||
    !redisUrl
  )
    throw new Error(
      'Set dedicated TEST_DATABASE_URL and TEST_REDIS_URL; native queue verification never silently skips.',
    );
  const namespace = `graff-hq-test-${randomUUID().slice(0, 8)}`;
  const telegramId = String(8000000000000 + randomInt(1000000));
  const config = makeConfig({
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    NODE_ENV: 'test',
    QUEUE_PREFIX: namespace,
    REMINDER_RECONCILE_MS: '1000',
    TELEGRAM_BOT_TOKEN: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    TELEGRAM_ALLOWED_USER_IDS: telegramId,
  });
  const db = new Database(config);
  const logger = new JsonLogger();
  const auth = new Authorization(config);
  const reminders = new ReminderService(auth, config, db);
  const queue = new Queue<{ id: string }>('reminders', {
    prefix: `${namespace}-test`,
    connection: redisOptions(redisUrl),
  });
  queue.on('error', (error: Error) =>
    logger.diagnostic('native_test_queue_error', error),
  );
  let scheduler: ReminderScheduler | undefined;
  let ownerId: string | undefined;
  try {
    await db.$connect();
    const owner = await db.user.create({ data: { telegramId } });
    ownerId = owner.id;
    const reminder = await db.$transaction((tx) =>
      reminders.create(
        tx,
        {
          ownerId: owner.id,
          sourceKey: namespace,
          requestId: namespace,
          receivedAt: new Date(),
          timezone: 'Asia/Tashkent',
        },
        {
          message: 'Native queue verification',
          dueExpression: 'in 30 minutes',
        },
        { botId: namespace, chatId: telegramId },
      ),
    );
    scheduler = new ReminderScheduler(config, db, reminders, logger);
    scheduler.onApplicationBootstrap();
    await scheduler.reconcile();
    expect(await queue.getJob(reminder.id)).toBeDefined();
    await scheduler.onModuleDestroy();
    scheduler = undefined;

    // Delete only this test's random queue namespace, never flush Redis.
    await queue.obliterate({ force: true });
    await db.reminder.update({
      where: { id: reminder.id },
      data: { dueAt: new Date(Date.now() + 1500) },
    });
    scheduler = new ReminderScheduler(config, db, reminders, logger);
    scheduler.onApplicationBootstrap();
    await scheduler.reconcile();
    const timeout = Date.now() + 12000;
    while (Date.now() < timeout) {
      if (
        (await db.reminder.findUniqueOrThrow({ where: { id: reminder.id } }))
          .status === 'READY'
      )
        break;
      await delay(100);
    }
    expect(
      (await db.reminder.findUniqueOrThrow({ where: { id: reminder.id } }))
        .status,
    ).toBe('READY');
    expect(
      await db.outboundMessage.count({ where: { reminderId: reminder.id } }),
    ).toBe(1);
    const outbox = new Outbox(db, auth, logger);
    let deliveries = 0;
    await outbox.deliverOne(namespace, async () => {
      deliveries++;
    });
    expect(deliveries).toBe(1);
    expect(
      (await db.reminder.findUniqueOrThrow({ where: { id: reminder.id } }))
        .status,
    ).toBe('SENT');

    const recurring = await db.$transaction(async (tx) => {
      const created = await reminders.create(
        tx,
        {
          ownerId: owner.id,
          sourceKey: `${namespace}-recurring`,
          requestId: `${namespace}-recurring`,
          receivedAt: new Date(),
          timezone: 'Asia/Tashkent',
        },
        {
          message: 'Native recurring verification',
          dueExpression: 'every day at 09:00',
        },
        { botId: namespace, chatId: telegramId },
      );
      return tx.reminder.update({
        where: { id: created.id },
        data: { dueAt: new Date(Date.now() + 1500) },
      });
    });
    await scheduler.reconcile();
    const recurringTimeout = Date.now() + 12000;
    while (Date.now() < recurringTimeout) {
      if (
        (await db.reminder.findUniqueOrThrow({ where: { id: recurring.id } }))
          .status === 'READY'
      )
        break;
      await delay(100);
    }
    expect(
      (await db.reminder.findUniqueOrThrow({ where: { id: recurring.id } }))
        .status,
    ).toBe('READY');
    await outbox.deliverOne(namespace, async () => {
      deliveries++;
    });
    const advanced = await db.reminder.findUniqueOrThrow({
      where: { id: recurring.id },
    });
    expect(advanced.status).toBe('SCHEDULED');
    expect(advanced.dueAt.getTime()).toBeGreaterThan(Date.now());
    await db.$transaction((tx) =>
      reminders.cancel(tx, owner.id, recurring.number),
    );
    expect(
      (await db.reminder.findUniqueOrThrow({ where: { id: recurring.id } }))
        .status,
    ).toBe('CANCELLED');
  } finally {
    await scheduler?.onModuleDestroy();
    await queue.obliterate({ force: true }).catch(() => undefined);
    await queue.close();
    if (ownerId) await db.user.delete({ where: { id: ownerId } });
    await db.$disconnect();
  }
});
