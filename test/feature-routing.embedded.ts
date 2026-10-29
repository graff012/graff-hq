import 'reflect-metadata';
import type { Prisma } from '../src/generated/prisma/client.js';
import type { Database } from '../src/database/database.js';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';
import type { ResearchDigestService } from '../src/research/digest.js';
import type { CareerDraftService } from '../src/career/drafts.js';
import { Authorization } from '../src/auth/auth.js';
import { JsonLogger } from '../src/common/logger.js';
import { TaskService } from '../src/tasks/tasks.js';
import { NoteService } from '../src/notes/notes.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { CareerAlertService } from '../src/career/alerts.js';
import { CareerTrackingService } from '../src/career/tracking.js';
import { CompoundPlanService } from '../src/productivity/compound-plan.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { Inbox } from '../src/telegram/inbox.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

test('research digests and drafts prepare outside transactions; alert preferences persist in the reply transaction', async () => {
  const embedded = await embeddedDatabase();
  try {
    let depth = 0;
    const db = new Proxy(embedded.db, {
      get(target, property) {
        if (property === '$transaction')
          return async (
            callback: (tx: Prisma.TransactionClient) => Promise<unknown>,
          ) => {
            depth++;
            try {
              return await target.$transaction(callback);
            } finally {
              depth--;
            }
          };
        const value: unknown = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as Database;
    const config = makeConfig();
    const auth = new Authorization(config);
    const tasks = new TaskService(auth);
    const inbox = new Inbox(db, auth, config);
    const digest = {
      prepare: async () => {
        expect(depth).toBe(0);
        return {
          kind: 'work',
          operation: 'researchDigest',
          text: 'Saved source digest',
        };
      },
    } as unknown as ResearchDigestService;
    const draft = {
      prepare: async (_ctx: unknown, input: string) => {
        expect(depth).toBe(0);
        expect(input).toContain('Engineer');
        return { kind: 'reply', text: 'Reviewable application draft' };
      },
    } as unknown as CareerDraftService;
    const interpreter = {
      prepare: async (_ctx: unknown, text: string) =>
        text.startsWith('Create task')
          ? {
              kind: 'tool',
              action: {
                name: 'proposeTaskAndNote',
                args: { task: 'review contract', note: 'Vendor may delay' },
              },
            }
          : { kind: 'tool', action: { name: 'getResearchDigest', args: {} } },
    } as unknown as Orchestrator;
    const dispatcher = new Dispatcher(
      db,
      auth,
      tasks,
      interpreter,
      inbox,
      new JsonLogger(),
      new ActionExecutor(
        tasks,
        new NoteService(auth),
        new ReminderService(auth, config, db),
      ),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      digest,
      draft,
      new CareerAlertService(auth),
      new CareerTrackingService(auth),
      new CompoundPlanService(auth, tasks, new NoteService(auth)),
    );
    const update = (id: number, text: string) => ({
      update_id: id,
      message: {
        message_id: id,
        date: Math.floor(Date.now() / 1000),
        from: { id: 123456789, is_bot: false, first_name: 'Owner' },
        chat: { id: 123456789, type: 'private' as const, first_name: 'Owner' },
        text,
      },
    });
    for (const [id, text] of [
      [1, '/digest research'],
      [2, 'Summarize my saved research'],
      [3, '/draft Engineer | Example | Python | Built services'],
      [4, '/career alerts on Engineer'],
      [5, '/career alerts off'],
      [6, '/jobsave https://hh.uz/vacancy/1234 My note'],
      [7, '/jobstatus 1 applied'],
      [8, '/joblist applied'],
      [9, '/plan Review report | Note: Check the new supplier'],
    ] as const) {
      await inbox.ingest('feature-bot', [update(id, text)]);
      await dispatcher.process((await inbox.claim('feature-bot'))!);
    }
    const reply = async (id: number) =>
      (
        await db.outboundMessage.findUniqueOrThrow({
          where: { operationKey: `feature-bot:${id}:reply:0` },
        })
      ).text;
    expect(await reply(1)).toBe('Saved source digest');
    expect(await reply(2)).toBe('Saved source digest');
    expect(await reply(3)).toBe('Reviewable application draft');
    expect(await reply(4)).toContain('alerts are on');
    expect(await reply(5)).toContain('alerts are off');
    expect(await reply(6)).toContain('Saved job #1');
    expect(await reply(7)).toContain('no application was sent');
    expect(await reply(8)).toContain('https://hh.uz/vacancy/1234');
    const plan = await reply(9);
    const proposalId = /\/confirmplan ([\w-]+)/.exec(plan ?? '')?.[1];
    expect(proposalId).toBeDefined();
    expect(await db.task.count()).toBe(0);
    expect(await db.note.count()).toBe(0);
    await inbox.ingest('feature-bot', [
      update(10, `/confirmplan ${proposalId}`),
    ]);
    await dispatcher.process((await inbox.claim('feature-bot'))!);
    expect(await reply(10)).toContain('Created task #1');
    expect(await db.task.count()).toBe(1);
    expect(await db.note.count()).toBe(1);
    await inbox.ingest('feature-bot', [
      update(11, 'Create task review contract and save note Vendor may delay'),
    ]);
    await dispatcher.process((await inbox.claim('feature-bot'))!);
    const naturalId = /\/confirmplan ([\w-]+)/.exec(
      (await reply(11)) ?? '',
    )?.[1];
    expect(naturalId).toBeDefined();
    expect(await db.task.count()).toBe(1);
    await inbox.ingest('feature-bot', [
      update(12, `/confirmplan ${naturalId}`),
    ]);
    await dispatcher.process((await inbox.claim('feature-bot'))!);
    expect(await db.task.count()).toBe(2);
    expect(await db.note.count()).toBe(2);
    expect((await db.careerAlert.findFirstOrThrow()).enabled).toBe(false);
  } finally {
    await embedded.close();
  }
});
