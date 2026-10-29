import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import { Database } from '../src/database/database.js';
import { Authorization } from '../src/auth/auth.js';
import { CareerAlertService } from '../src/career/alerts.js';
import { Outbox } from '../src/telegram/outbox.js';
import { JsonLogger } from '../src/common/logger.js';
import { makeConfig } from './helpers.js';

test('native PostgreSQL prevents an in-flight failed alert from retrying after opt-out', async () => {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (
    !databaseUrl ||
    !new URL(databaseUrl).pathname.startsWith('/graffhq_test')
  )
    throw new Error(
      'A dedicated TEST_DATABASE_URL is required; native checks never silently skip.',
    );
  const telegramId = String(8000000000000 + randomInt(1000000));
  const botId = `career-native-${randomUUID()}`;
  const config = makeConfig({
    DATABASE_URL: databaseUrl,
    TELEGRAM_ALLOWED_USER_IDS: telegramId,
  });
  const db = new Database(config);
  const auth = new Authorization(config);
  const alerts = new CareerAlertService(auth);
  const outbox = new Outbox(db, auth, new JsonLogger(), config, alerts);
  let ownerId: string | undefined;
  let releaseSend: (() => void) | undefined;
  try {
    await db.$connect();
    const owner = await db.user.create({ data: { telegramId } });
    ownerId = owner.id;
    await db.$transaction((tx) =>
      alerts.execute(tx, owner.id, botId, telegramId, 'on TypeScript'),
    );
    const settings = await db.careerAlert.findUniqueOrThrow({
      where: { ownerId: owner.id },
    });
    const notice = await db.careerAlertNotice.create({
      data: {
        ownerId: owner.id,
        botId,
        version: settings.version,
        vacancyId: '123456789',
        text: 'Vacancy https://hh.uz/vacancy/123456789',
        status: 'PENDING',
      },
    });
    await db.outboundMessage.create({
      data: {
        operationKey: `career-alert:${notice.id}`,
        botId,
        ownerId: owner.id,
        chatId: telegramId,
        text: notice.text,
        careerAlertNoticeId: notice.id,
      },
    });
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const released = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const delivery = outbox.deliverOne(botId, async () => {
      signalStarted();
      await released;
      throw new Error('Simulated Telegram outage');
    });
    await started;
    await db.$transaction((tx) =>
      alerts.execute(tx, owner.id, botId, telegramId, 'off'),
    );
    releaseSend!();
    await delivery;
    expect(
      (
        await db.careerAlertNotice.findUniqueOrThrow({
          where: { id: notice.id },
        })
      ).status,
    ).toBe('FAILED');
    expect(
      (
        await db.outboundMessage.findUniqueOrThrow({
          where: { careerAlertNoticeId: notice.id },
        })
      ).status,
    ).toBe('FAILED');
    expect(
      await outbox.deliverOne(botId, async () => {
        throw new Error('Unexpected retry');
      }),
    ).toBe(false);
  } finally {
    releaseSend?.();
    if (ownerId) await db.user.delete({ where: { id: ownerId } });
    await db.$disconnect();
  }
});
