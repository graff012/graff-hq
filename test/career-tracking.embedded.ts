import 'reflect-metadata';
import { Authorization } from '../src/auth/auth.js';
import {
  CareerTrackingService,
  vacancyReference,
} from '../src/career/tracking.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

test('job tracking is owner-scoped, deduplicated and records status without external actions', async () => {
  const embedded = await embeddedDatabase();
  try {
    const config = makeConfig({ TELEGRAM_ALLOWED_USER_IDS: '123456789,999' });
    const service = new CareerTrackingService(new Authorization(config));
    const owner = await embedded.db.user.create({
      data: { telegramId: '123456789' },
    });
    const other = await embedded.db.user.create({
      data: { telegramId: '999' },
    });
    const ctx = {
      ownerId: owner.id,
      requestId: 'one',
      sourceKey: 'one',
      receivedAt: new Date(),
      timezone: 'Asia/Tashkent',
    };
    expect(vacancyReference('https://hh.uz/vacancy/123?track=abc').url).toBe(
      'https://hh.uz/vacancy/123',
    );
    expect(() =>
      vacancyReference('https://attacker.example/vacancy/123'),
    ).toThrow('INVALID_JOB_URL');
    const saved = await embedded.db.$transaction((tx) =>
      service.save(
        tx,
        ctx,
        'https://hh.uz/vacancy/123?track=abc',
        'Backend role',
      ),
    );
    expect(saved).toContain('Saved job #1');
    const duplicate = await embedded.db.$transaction((tx) =>
      service.save(
        tx,
        { ...ctx, requestId: 'two' },
        'https://hh.ru/vacancy/123',
        'different note',
      ),
    );
    expect(duplicate).toContain('Already saved job #1');
    expect(await embedded.db.trackedJob.count()).toBe(1);
    const list = await embedded.db.$transaction((tx) =>
      service.list(tx, owner.id, 'all', 1),
    );
    expect(list).toContain('Backend role');
    expect(
      await embedded.db.$transaction((tx) =>
        service.list(tx, other.id, 'all', 1),
      ),
    ).not.toContain('Backend role');
    await expect(
      embedded.db.$transaction((tx) =>
        service.status(tx, other.id, 1, 'applied'),
      ),
    ).rejects.toThrow('JOB_NOT_FOUND');
    const applied = await embedded.db.$transaction((tx) =>
      service.status(tx, owner.id, 1, 'applied'),
    );
    expect(applied).toContain('no application was sent');
    expect((await embedded.db.trackedJob.findFirstOrThrow()).status).toBe(
      'APPLIED',
    );
    await embedded.db.user.update({
      where: { id: owner.id },
      data: { active: false },
    });
    await expect(
      embedded.db.$transaction((tx) => service.list(tx, owner.id, 'all', 1)),
    ).rejects.toThrow('FORBIDDEN');
  } finally {
    await embedded.close();
  }
});
