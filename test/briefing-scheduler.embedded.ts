import 'reflect-metadata';
import { Authorization } from '../src/auth/auth.js';
import { JsonLogger } from '../src/common/logger.js';
import { Outbox } from '../src/telegram/outbox.js';
import {
  BriefingScheduler,
  dueBriefing,
} from '../src/work/briefing-scheduler.js';
import type { WorkService } from '../src/work/work.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('scheduled briefings', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  const now = new Date('2026-10-27T03:15:00Z'); // 08:15 in Tashkent
  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });
  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "OutboundMessage", "ExecutionRecord", "User" CASCADE',
    );
    await embedded.db.user.create({
      data: { telegramId: '123456789', timezone: 'Asia/Tashkent' },
    });
  });
  afterAll(async () => {
    await embedded.close();
  });

  test('uses the owner timezone, handles the window and does not replay old days', () => {
    expect(dueBriefing(now, 'Asia/Tashkent', 'morning')).toEqual({
      slot: 'morning',
      date: '2026-10-27',
    });
    expect(
      dueBriefing(new Date('2026-10-27T02:59:00Z'), 'Asia/Tashkent', 'both'),
    ).toBeNull();
    expect(
      dueBriefing(new Date('2026-10-27T05:00:00Z'), 'Asia/Tashkent', 'both'),
    ).toBeNull();
    expect(
      dueBriefing(new Date('2026-10-27T14:10:00Z'), 'Asia/Tashkent', 'both'),
    ).toEqual({ slot: 'evening', date: '2026-10-27' });
    expect(
      dueBriefing(new Date('2026-10-27T14:10:00Z'), 'Asia/Tashkent', 'morning'),
    ).toBeNull();
    expect(dueBriefing(now, 'Asia/Tashkent', 'off')).toBeNull();
  });

  test('persists one private reply and does not repeat it on reconciliation or restart', async () => {
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789',
      SCHEDULED_BRIEFINGS: 'both',
    });
    let calls = 0;
    const work = {
      prepare: async () => {
        calls++;
        return { text: 'Grounded work briefing' };
      },
    } as unknown as WorkService;
    const scheduler = new BriefingScheduler(
      config,
      embedded.db,
      new Authorization(config),
      work,
    );
    await scheduler.runDue('bot', () => true, now);
    await scheduler.runDue('bot', () => true, now);
    await new BriefingScheduler(
      config,
      embedded.db,
      new Authorization(config),
      work,
    ).runDue('bot', () => true, now);
    expect(calls).toBe(1);
    const messages = await embedded.db.outboundMessage.findMany();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      chatId: '123456789',
      text: expect.stringContaining('Morning briefing — 2026-10-27'),
    });
    expect(
      (await embedded.db.executionRecord.findFirstOrThrow()).operation,
    ).toBe('scheduledMorningBriefing');
    const outbox = new Outbox(
      embedded.db,
      new Authorization(config),
      new JsonLogger(),
      config,
    );
    const sent: string[] = [];
    await outbox.deliverOne('bot', async (_chat, text) => {
      sent.push(text);
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Grounded work briefing');
  });

  test('disabled, inactive and non-owner cases never read work', async () => {
    let calls = 0;
    const work = {
      prepare: async () => {
        calls++;
        return { text: 'private' };
      },
    } as unknown as WorkService;
    const off = makeConfig({ TELEGRAM_ALLOWED_USER_IDS: '123456789' });
    await new BriefingScheduler(
      off,
      embedded.db,
      new Authorization(off),
      work,
    ).runDue('bot', () => true, now);
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789,999',
      WORK_OWNER_TELEGRAM_ID: '999',
      SCHEDULED_BRIEFINGS: 'both',
    });
    await new BriefingScheduler(
      config,
      embedded.db,
      new Authorization(config),
      work,
    ).runDue('bot', () => true, now);
    const enabled = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789',
      SCHEDULED_BRIEFINGS: 'morning',
    });
    await new BriefingScheduler(
      enabled,
      embedded.db,
      new Authorization(enabled),
      work,
    ).runDue('bot', () => false, now);
    expect(calls).toBe(0);
    expect(await embedded.db.outboundMessage.count()).toBe(0);
  });

  test('scheduled briefing includes only the work owner’s recent saved research references', async () => {
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789,999',
      WORK_OWNER_TELEGRAM_ID: '123456789',
      SCHEDULED_BRIEFINGS: 'morning',
    });
    const owner = await embedded.db.user.findUniqueOrThrow({
      where: { telegramId: '123456789' },
    });
    const other = await embedded.db.user.create({
      data: { telegramId: '999' },
    });
    await embedded.db.researchItem.createMany({
      data: [
        {
          ownerId: owner.id,
          number: 1,
          sourceUrl: 'https://example.com/own',
          canonicalUrl: 'https://example.com/own',
          sourceDomain: 'example.com',
          sourceKey: 'owner-ref',
          note: '',
        },
        {
          ownerId: other.id,
          number: 1,
          sourceUrl: 'https://example.com/private',
          canonicalUrl: 'https://example.com/private',
          sourceDomain: 'example.com',
          sourceKey: 'other-ref',
          note: '',
        },
      ],
    });
    const work = {
      prepare: async () => ({ text: 'Work briefing' }),
    } as unknown as WorkService;
    await new BriefingScheduler(
      config,
      embedded.db,
      new Authorization(config),
      work,
    ).runDue('bot', () => true, now);
    const reply = (await embedded.db.outboundMessage.findFirstOrThrow()).text;
    expect(reply).toContain('https://example.com/own');
    expect(reply).toContain('pages not fetched');
    expect(reply).not.toContain('https://example.com/private');
  });

  test('disabling scheduled briefings blocks already queued work at delivery', async () => {
    const enabled = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789',
      SCHEDULED_BRIEFINGS: 'morning',
    });
    const work = {
      prepare: async () => ({ text: 'private' }),
    } as unknown as WorkService;
    await new BriefingScheduler(
      enabled,
      embedded.db,
      new Authorization(enabled),
      work,
    ).runDue('bot', () => true, now);
    const off = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789',
      SCHEDULED_BRIEFINGS: 'off',
    });
    let sent = false;
    await new Outbox(
      embedded.db,
      new Authorization(off),
      new JsonLogger(),
      off,
    ).deliverOne('bot', async () => {
      sent = true;
    });
    expect(sent).toBe(false);
    expect((await embedded.db.outboundMessage.findFirstOrThrow()).status).toBe(
      'FAILED',
    );
  });

  test('an old queued briefing expires before it can be sent', async () => {
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789',
      SCHEDULED_BRIEFINGS: 'morning',
    });
    const work = {
      prepare: async () => ({ text: 'stale private briefing' }),
    } as unknown as WorkService;
    await new BriefingScheduler(
      config,
      embedded.db,
      new Authorization(config),
      work,
    ).runDue('bot', () => true, now);
    await embedded.db.outboundMessage.updateMany({
      data: { createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) },
    });
    let sent = false;
    await new Outbox(
      embedded.db,
      new Authorization(config),
      new JsonLogger(),
      config,
    ).deliverOne('bot', async () => {
      sent = true;
    });
    expect(sent).toBe(false);
    expect((await embedded.db.outboundMessage.findFirstOrThrow()).status).toBe(
      'FAILED',
    );
  });
});
