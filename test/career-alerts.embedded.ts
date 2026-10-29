import 'reflect-metadata';
import type { CareerHttp } from '../src/career/career.js';
import {
  CareerAlertScheduler,
  CareerAlertService,
} from '../src/career/alerts.js';
import { Authorization } from '../src/auth/auth.js';
import { UserError } from '../src/common/errors.js';
import { JsonLogger } from '../src/common/logger.js';
import { Outbox } from '../src/telegram/outbox.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('durable private job alerts', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  let owner: string;
  const auth = new Authorization(
    makeConfig({ TELEGRAM_ALLOWED_USER_IDS: '123456789,999' }),
  );
  const service = new CareerAlertService(auth);
  const vacancy = (id: string) => ({
    id,
    name: `Engineer ${id}`,
    alternate_url: `https://hh.uz/vacancy/${id}`,
    employer: { name: 'Company' },
    area: { name: 'Tashkent' },
    salary: null,
  });

  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });
  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "OutboundMessage", "User" CASCADE',
    );
    owner = (
      await embedded.db.user.create({ data: { telegramId: '123456789' } })
    ).id;
  });
  afterAll(async () => {
    await embedded.close();
  });
  const command = (args: string) =>
    embedded.db.$transaction((tx) =>
      service.execute(tx, owner, 'bot', '123456789', args),
    );
  const makeScheduler = (search: CareerHttp['search']) =>
    new CareerAlertScheduler(
      embedded.db,
      auth,
      { search } as CareerHttp,
      new JsonLogger(),
    );

  test('requires opt-in, establishes a baseline, then queues each newly seen vacancy once', async () => {
    let calls = 0;
    const rows = [vacancy('1')];
    const scheduler = makeScheduler(async (query) => {
      calls++;
      expect(query).toMatchObject({
        query: 'TypeScript',
        area: '97',
        page: 1,
        orderBy: 'publication_time',
      });
      return { items: rows, found: rows.length };
    });
    const now = new Date(Date.now() + 1000);
    await scheduler.runDue('bot', () => true, now);
    expect(calls).toBe(0);
    await command('on TypeScript');
    await scheduler.runDue('bot', () => true, now);
    expect(calls).toBe(1);
    expect(await embedded.db.outboundMessage.count()).toBe(0);
    expect(
      (await embedded.db.careerAlertNotice.findFirstOrThrow()).status,
    ).toBe('SUCCEEDED');
    rows.push(vacancy('2'));
    await scheduler.runDue(
      'bot',
      () => true,
      new Date(now.getTime() + 86400000),
    );
    expect(calls).toBe(2);
    const message = await embedded.db.outboundMessage.findFirstOrThrow();
    expect(message.chatId).toBe('123456789');
    expect(message.text).toContain('https://hh.uz/vacancy/2');
    expect(message.text).not.toContain('https://hh.uz/vacancy/1');
    await scheduler.runDue(
      'bot',
      () => true,
      new Date(now.getTime() + 2 * 86400000),
    );
    expect(await embedded.db.outboundMessage.count()).toBe(1);
    expect(await embedded.db.careerAlertNotice.count()).toBe(2);
  });

  test('recovers a pending alert when an outbox-free backup is restored, but never a completed one', async () => {
    const rows = [vacancy('1')];
    const scheduler = makeScheduler(async () => ({
      items: rows,
      found: rows.length,
    }));
    const now = new Date(Date.now() + 1000);
    await command('on Python');
    await scheduler.runDue('bot', () => true, now);
    rows.push(vacancy('2'));
    await scheduler.runDue(
      'bot',
      () => true,
      new Date(now.getTime() + 86400000),
    );
    const initial = await embedded.db.outboundMessage.findFirstOrThrow();
    await embedded.db.outboundMessage.delete({ where: { id: initial.id } });
    await scheduler.runDue(
      'bot',
      () => true,
      new Date(now.getTime() + 86401000),
    );
    const restored = await embedded.db.outboundMessage.findFirstOrThrow();
    expect(restored.operationKey).toBe(initial.operationKey);
    await embedded.db.careerAlertNotice.update({
      where: { id: restored.careerAlertNoticeId! },
      data: { status: 'SUCCEEDED' },
    });
    await embedded.db.outboundMessage.delete({ where: { id: restored.id } });
    await scheduler.runDue(
      'bot',
      () => true,
      new Date(now.getTime() + 86402000),
    );
    expect(await embedded.db.outboundMessage.count()).toBe(0);
  });

  test('turning alerts off cancels pending notices and blocks send-time checks', async () => {
    const rows = [vacancy('1')];
    const scheduler = makeScheduler(async () => ({
      items: rows,
      found: rows.length,
    }));
    const now = new Date(Date.now() + 1000);
    await command('on Python');
    await scheduler.runDue('bot', () => true, now);
    rows.push(vacancy('2'));
    await scheduler.runDue(
      'bot',
      () => true,
      new Date(now.getTime() + 86400000),
    );
    const message = await embedded.db.outboundMessage.findFirstOrThrow();
    expect(
      await service.permitsDelivery(
        embedded.db,
        message.careerAlertNoticeId!,
        owner,
        'bot',
      ),
    ).toBe(true);
    await command('off');
    expect(
      await service.permitsDelivery(
        embedded.db,
        message.careerAlertNoticeId!,
        owner,
        'bot',
      ),
    ).toBe(false);
    expect((await embedded.db.outboundMessage.findFirstOrThrow()).status).toBe(
      'FAILED',
    );
    expect(
      (
        await embedded.db.careerAlertNotice.findUniqueOrThrow({
          where: { id: message.careerAlertNoticeId! },
        })
      ).text,
    ).toBeNull();
  });

  test('outbox delivery atomically settles a notice so restoring without the outbound row cannot resend it', async () => {
    const rows = [vacancy('1')];
    const scheduler = makeScheduler(async () => ({
      items: rows,
      found: rows.length,
    }));
    const now = new Date(Date.now() + 1000);
    await command('on Python');
    await scheduler.runDue('bot', () => true, now);
    rows.push(vacancy('2'));
    await scheduler.runDue(
      'bot',
      () => true,
      new Date(now.getTime() + 86400000),
    );
    const initial = await embedded.db.outboundMessage.findFirstOrThrow();
    let sends = 0;
    await new Outbox(
      embedded.db,
      auth,
      new JsonLogger(),
      undefined,
      service,
    ).deliverOne('bot', async () => {
      sends++;
    });
    expect(sends).toBe(1);
    const sent = await embedded.db.careerAlertNotice.findUniqueOrThrow({
      where: { id: initial.careerAlertNoticeId! },
    });
    expect(sent.status).toBe('SUCCEEDED');
    expect(sent.text).toBeNull();
    await embedded.db.outboundMessage.delete({ where: { id: initial.id } });
    await scheduler.runDue(
      'bot',
      () => true,
      new Date(now.getTime() + 86401000),
    );
    expect(await embedded.db.outboundMessage.count()).toBe(0);
  });

  test('an alert turned off during a failed send is not retried', async () => {
    const rows = [vacancy('1')];
    const scheduler = makeScheduler(async () => ({
      items: rows,
      found: rows.length,
    }));
    const now = new Date(Date.now() + 1000);
    await command('on Python');
    await scheduler.runDue('bot', () => true, now);
    rows.push(vacancy('2'));
    await scheduler.runDue(
      'bot',
      () => true,
      new Date(now.getTime() + 86400000),
    );
    const initial = await embedded.db.outboundMessage.findFirstOrThrow();
    await new Outbox(
      embedded.db,
      auth,
      new JsonLogger(),
      undefined,
      service,
    ).deliverOne('bot', async () => {
      await command('off');
      throw new Error('simulated uncertain send');
    });
    const message = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { id: initial.id },
    });
    const notice = await embedded.db.careerAlertNotice.findUniqueOrThrow({
      where: { id: initial.careerAlertNoticeId! },
    });
    expect(message.status).toBe('FAILED');
    expect(notice.status).toBe('FAILED');
    expect(notice.text).toBeNull();
    expect(
      await new Outbox(
        embedded.db,
        auth,
        new JsonLogger(),
        undefined,
        service,
      ).deliverOne('bot', async () => {
        throw new Error('must not send');
      }),
    ).toBe(false);
  });

  test('provider failures retry later instead of marking an empty successful baseline', async () => {
    const scheduler = makeScheduler(async () => {
      throw new UserError('CAREER_ACCESS', 'Blocked');
    });
    const now = new Date(Date.now() + 1000);
    await command('on Python');
    await scheduler.runDue('bot', () => true, now);
    const alert = await embedded.db.careerAlert.findUniqueOrThrow({
      where: { ownerId: owner },
    });
    expect(alert.initialized).toBe(false);
    expect(alert.lastError).toBe('CAREER_ACCESS');
    expect(alert.nextScanAt.getTime()).toBe(now.getTime() + 3600000);
    expect(await embedded.db.outboundMessage.count()).toBe(0);
  });

  test('does not commit a scan if owner turns off alerts while provider is being read', async () => {
    let finish!: (value: unknown) => void;
    let started!: () => void;
    const waitStart = new Promise<void>((resolve) => {
      started = resolve;
    });
    const scheduler = makeScheduler(async () => {
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const now = new Date(Date.now() + 1000);
    await command('on Python');
    const run = scheduler.runDue('bot', () => true, now);
    await waitStart;
    await command('off');
    finish({ items: [vacancy('1')], found: 1 });
    await run;
    expect(await embedded.db.careerAlertNotice.count()).toBe(0);
    expect(await embedded.db.outboundMessage.count()).toBe(0);
  });

  test('changing the search area while a provider call runs discards that stale scan', async () => {
    let finish!: (value: unknown) => void;
    let started!: () => void;
    const waitStart = new Promise<void>((resolve) => {
      started = resolve;
    });
    const scheduler = makeScheduler(async () => {
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    await command('on Python');
    const run = scheduler.runDue(
      'bot',
      () => true,
      new Date(Date.now() + 1000),
    );
    await waitStart;
    await embedded.db.careerPreference.create({
      data: { ownerId: owner, areaId: 'all' },
    });
    finish({ items: [vacancy('1')], found: 1 });
    await run;
    expect(await embedded.db.careerAlertNotice.count()).toBe(0);
    expect(
      (
        await embedded.db.careerAlert.findUniqueOrThrow({
          where: { ownerId: owner },
        })
      ).initialized,
    ).toBe(false);
  });

  test('only an explicitly authorized private chat can configure alerts', async () => {
    await expect(
      embedded.db.$transaction((tx) =>
        service.execute(tx, owner, 'bot', '999', 'on Python'),
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(command('on --area all Python')).rejects.toMatchObject({
      code: 'CAREER_ALERT_INPUT',
    });
    await embedded.db.user.update({
      where: { id: owner },
      data: { active: false },
    });
    await expect(command('on Python')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(await embedded.db.careerAlert.count()).toBe(0);
  });

  test('drops old notice contents and excludes them from recovery', async () => {
    const now = new Date(Date.now() + 1000);
    await command('on Python');
    const setting = await embedded.db.careerAlert.findUniqueOrThrow({
      where: { ownerId: owner },
    });
    const notice = await embedded.db.careerAlertNotice.create({
      data: {
        ownerId: owner,
        botId: 'bot',
        version: setting.version,
        vacancyId: '123',
        text: 'Old private alert',
        createdAt: new Date(now.getTime() - 8 * 86400000),
      },
    });
    const scheduler = makeScheduler(async () => ({ items: [], found: 0 }));
    await scheduler.runDue('bot', () => true, now);
    const result = await embedded.db.careerAlertNotice.findUniqueOrThrow({
      where: { id: notice.id },
    });
    expect(result.status).toBe('FAILED');
    expect(result.text).toBeNull();
    expect(await embedded.db.outboundMessage.count()).toBe(0);
  });
});
