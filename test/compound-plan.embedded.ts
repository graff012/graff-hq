import 'reflect-metadata';
import { Authorization } from '../src/auth/auth.js';
import { UserError } from '../src/common/errors.js';
import { CompoundPlanService } from '../src/productivity/compound-plan.js';
import { NoteService } from '../src/notes/notes.js';
import { TaskService } from '../src/tasks/tasks.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('confirmed compound task and note plan', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  let ownerId: string;
  let otherId: string;
  const config = makeConfig({ TELEGRAM_ALLOWED_USER_IDS: '123456789,999' });
  const auth = new Authorization(config);
  const service = new CompoundPlanService(
    auth,
    new TaskService(auth),
    new NoteService(auth),
  );
  const context = (id: string, requestId: string) => ({
    ownerId: id,
    requestId,
    sourceKey: requestId,
    receivedAt: new Date(),
    timezone: 'Asia/Tashkent',
  });
  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });
  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
    ownerId = (
      await embedded.db.user.create({ data: { telegramId: '123456789' } })
    ).id;
    otherId = (await embedded.db.user.create({ data: { telegramId: '999' } }))
      .id;
  });
  afterAll(async () => {
    await embedded.close();
  });

  test('shows exact plan and creates nothing until owner confirms the matching ID', async () => {
    const review = await embedded.db.$transaction((tx) =>
      service.propose(
        tx,
        context(ownerId, 'one'),
        'Check Polychemicals | Idea: review AI agents | and tooling',
      ),
    );
    const pending = await embedded.db.pendingAction.findUniqueOrThrow({
      where: { ownerId },
    });
    expect(
      await embedded.db.$transaction((tx) =>
        service.propose(
          tx,
          context(ownerId, 'one'),
          'Check Polychemicals | Idea: review AI agents | and tooling',
        ),
      ),
    ).toBe(review);
    expect(review).toContain(`Task: Check Polychemicals`);
    expect(review).toContain('Note: Idea: review AI agents | and tooling');
    expect(review).toContain(`/confirmplan ${pending.id}`);
    expect(await embedded.db.task.count()).toBe(0);
    expect(await embedded.db.note.count()).toBe(0);
    await expect(
      embedded.db.$transaction((tx) =>
        service.confirm(tx, context(otherId, 'other'), pending.id),
      ),
    ).rejects.toThrow('PLAN_NOT_FOUND');
    await embedded.db.$transaction((tx) =>
      service.confirm(tx, context(ownerId, 'confirm'), pending.id),
    );
    const task = await embedded.db.task.findFirstOrThrow();
    const note = await embedded.db.note.findFirstOrThrow();
    expect(task).toMatchObject({
      ownerId,
      title: 'Check Polychemicals',
      dueKind: 'NONE',
    });
    expect(note).toMatchObject({
      ownerId,
      content: 'Idea: review AI agents | and tooling',
    });
    expect(await embedded.db.pendingAction.count()).toBe(0);
    await expect(
      embedded.db.$transaction((tx) =>
        service.confirm(tx, context(ownerId, 'retry'), pending.id),
      ),
    ).rejects.toThrow('PLAN_NOT_FOUND');
    expect(await embedded.db.task.count()).toBe(1);
    expect(await embedded.db.note.count()).toBe(1);
  });

  test('does not replace another clarification, and expires without writes', async () => {
    const ctx = context(ownerId, 'proposal');
    const start = new Date('2026-10-27T00:00:00Z');
    await embedded.db.$transaction((tx) =>
      service.propose(tx, ctx, 'Do the work | Save a note', start),
    );
    const pending = await embedded.db.pendingAction.findUniqueOrThrow({
      where: { ownerId },
    });
    await expect(
      embedded.db.$transaction((tx) =>
        service.propose(
          tx,
          context(ownerId, 'second'),
          'Other | Different',
          start,
        ),
      ),
    ).rejects.toThrow('PLAN_PENDING');
    await expect(
      embedded.db.$transaction((tx) =>
        service.confirm(
          tx,
          ctx,
          pending.id,
          new Date(start.getTime() + 86400000),
        ),
      ),
    ).rejects.toThrow('PLAN_EXPIRED');
    expect(await embedded.db.task.count()).toBe(0);
    expect(await embedded.db.note.count()).toBe(0);
  });

  test('a caught note failure rolls back task and leaves the proposal intact', async () => {
    const ctx = context(ownerId, 'atomic');
    await embedded.db.$transaction((tx) =>
      service.propose(tx, ctx, 'Task title | Note content'),
    );
    const pending = await embedded.db.pendingAction.findUniqueOrThrow({
      where: { ownerId },
    });
    const failingNotes = {
      create: async () => {
        throw new UserError('SIMULATED', 'failure');
      },
    } as unknown as NoteService;
    const failure = new CompoundPlanService(
      auth,
      new TaskService(auth),
      failingNotes,
    );
    await embedded.db.$transaction(async (tx) => {
      try {
        await failure.confirm(tx, ctx, pending.id);
      } catch (error) {
        expect(error).toBeInstanceOf(UserError);
      }
    });
    expect(await embedded.db.task.count()).toBe(0);
    expect(await embedded.db.note.count()).toBe(0);
    expect(
      (await embedded.db.user.findUniqueOrThrow({ where: { id: ownerId } }))
        .taskCounter,
    ).toBe(0);
    expect(await embedded.db.pendingAction.count()).toBe(1);
  });
});
