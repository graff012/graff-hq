import { embeddedDatabase } from './embedded-database.js';

test('saved tasks survive an embedded database snapshot and fresh client', async () => {
  const original = await embeddedDatabase();
  const owner = await original.db.user.create({
    data: { telegramId: '123456789' },
  });
  await original.db.task.create({
    data: {
      ownerId: owner.id,
      number: 1,
      title: 'Persisted task',
      sourceKey: 'restart:createTask',
      dueKind: 'DATE',
      dueDate: new Date('2099-01-01T00:00:00Z'),
      dueTimezone: 'Asia/Tashkent',
    },
  });
  const snapshot = await original.snapshot();
  await original.close();
  const restored = await embeddedDatabase(snapshot);
  try {
    const task = await restored.db.task.findUniqueOrThrow({
      where: { sourceKey: 'restart:createTask' },
    });
    expect(task.title).toBe('Persisted task');
    expect(task.dueDate?.toISOString()).toBe('2099-01-01T00:00:00.000Z');
  } finally {
    await restored.close();
  }
});
