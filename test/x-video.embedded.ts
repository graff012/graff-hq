import 'reflect-metadata';
import { jest } from '@jest/globals';
import type { Update } from 'grammy/types';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { Authorization } from '../src/auth/auth.js';
import { UserError } from '../src/common/errors.js';
import { JsonLogger } from '../src/common/logger.js';
import { XVideoService } from '../src/media/x-video.js';
import type {
  XVideoPart,
  XVideoResult,
  XVideoRunner,
} from '../src/media/x-video-runner.js';
import { NoteService } from '../src/notes/notes.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { TaskService } from '../src/tasks/tasks.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { Inbox } from '../src/telegram/inbox.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('X (Twitter) video download (embedded PostgreSQL)', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  const botId = '123456';
  const ownerTelegramId = '123456789';
  const secondTelegramId = '987654321';

  function buildHarness(options?: {
    enabled?: boolean;
    allowedUsers?: string;
    runner?: XVideoRunner;
  }) {
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: options?.allowedUsers ?? ownerTelegramId,
      TELEGRAM_BOT_TOKEN: `${botId}:ABCDEFGHIJKLMNOPQRSTUVWXYZ`,
      X_VIDEO_ENABLED: options?.enabled === false ? 'false' : 'true',
    });
    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const tasks = new TaskService(auth);
    const notes = new NoteService(auth);
    const reminders = new ReminderService(auth, config, embedded.db);
    const actions = new ActionExecutor(tasks, notes, reminders);
    const inbox = new Inbox(embedded.db, auth, config);
    const runner: XVideoRunner = options?.runner ?? {
      extract: jest.fn(async () => {
        throw new Error('NOT_CONFIGURED');
      }),
    };
    const xVideo = new XVideoService(config, embedded.db, auth, logger, runner);
    const orchestrator = {
      prepare: jest.fn(async () => ({
        kind: 'reply' as const,
        text: 'orchestrator-called',
      })),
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
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      xVideo,
    );
    return {
      inbox,
      dispatcher,
      xVideo,
      orchestrator,
      runner,
    };
  }

  let updateCounter = 800;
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

  async function runUpdate(
    harness: ReturnType<typeof buildHarness>,
    update: Update,
  ): Promise<string> {
    await harness.inbox.ingest(botId, [update]);
    const key = await harness.inbox.claim(botId);
    if (key) await harness.dispatcher.process(key);
    const outbound = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: `${botId}:${update.update_id}:reply:0` },
    });
    return outbound.text ?? '';
  }

  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });

  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "XVideoJob", "OutboundMessage", "TelegramUpdate", "TelegramPollingState", "ExecutionRecord", "PendingAction", "User" CASCADE',
    );
  });

  afterAll(async () => {
    await embedded.close();
  });

  test('enforces SQL CHECK constraints on XVideoJob', async () => {
    const user = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId, timezone: 'Asia/Tashkent' },
    });

    await expect(
      embedded.db.xVideoJob.create({
        data: {
          ownerId: user.id,
          botId,
          chatId: ownerTelegramId,
          statusId: '01234',
          canonicalUrl: 'https://x.com/i/status/01234',
          sourceKey: 'xcheck-1',
        },
      }),
    ).rejects.toThrow();

    await expect(
      embedded.db.xVideoJob.create({
        data: {
          ownerId: user.id,
          botId,
          chatId: ownerTelegramId,
          statusId: '1234567890',
          canonicalUrl: 'https://evil.com/i/status/1234567890',
          sourceKey: 'xcheck-2',
        },
      }),
    ).rejects.toThrow();

    await expect(
      embedded.db.xVideoJob.create({
        data: {
          ownerId: user.id,
          botId,
          chatId: ownerTelegramId,
          statusId: '1234567890',
          canonicalUrl: 'https://x.com/i/status/1234567890',
          partsTotal: 0,
          sourceKey: 'xcheck-3',
        },
      }),
    ).rejects.toThrow();

    await expect(
      embedded.db.xVideoJob.create({
        data: {
          ownerId: user.id,
          botId,
          chatId: ownerTelegramId,
          statusId: '1234567890',
          canonicalUrl: 'https://x.com/i/status/1234567890',
          attempts: -1,
          sourceKey: 'xcheck-4',
        },
      }),
    ).rejects.toThrow();
  });

  test('routes /xvideo and bare X links deterministically without AI calls', async () => {
    const disabled = buildHarness({ enabled: false });
    const disabledReply = await runUpdate(
      disabled,
      messageUpdate('/xvideo https://x.com/jack/status/123456'),
    );
    expect(disabledReply).toContain('disabled');
    expect(await embedded.db.xVideoJob.count()).toBe(0);

    // When disabled, bare X links still pass to orchestrator normally.
    const bareWhileDisabled = await runUpdate(
      disabled,
      messageUpdate('https://x.com/jack/status/123456'),
    );
    expect(bareWhileDisabled).toBe('orchestrator-called');
    expect(disabled.orchestrator.prepare).toHaveBeenCalledTimes(1);

    const enabled = buildHarness({ enabled: true });

    const usageReply = await runUpdate(enabled, messageUpdate('/xvideo'));
    expect(usageReply).toContain('Use /xvideo');

    const badUrlReply = await runUpdate(
      enabled,
      messageUpdate('/xvideo https://evil.com/jack/status/123456'),
    );
    expect(badUrlReply).toContain('valid HTTPS X (Twitter) post link');

    const cmdReply = await runUpdate(
      enabled,
      messageUpdate('/xvideo https://twitter.com/jack/status/123456?s=20'),
    );
    expect(cmdReply).toContain('Queued X video for 123456');

    const bareReply = await runUpdate(
      enabled,
      messageUpdate('https://fxtwitter.com/OpenAI/status/9876543210'),
    );
    expect(bareReply).toContain('Queued X video for 9876543210');
    // Bare X link auto-trigger must not invoke the AI orchestrator.
    expect(enabled.orchestrator.prepare).not.toHaveBeenCalled();

    const jobs = await embedded.db.xVideoJob.findMany({
      orderBy: { createdAt: 'asc' },
    });
    expect(jobs).toHaveLength(2);
    expect(jobs[0]?.canonicalUrl).toBe('https://x.com/i/status/123456');
    expect(jobs[1]?.canonicalUrl).toBe('https://x.com/i/status/9876543210');

    // Enqueueing a 3rd succeeds; 4th hits concurrent active limit of 3.
    await runUpdate(
      enabled,
      messageUpdate('/xvideo https://x.com/i/status/111222333'),
    );
    const busyReply = await runUpdate(
      enabled,
      messageUpdate('/xvideo https://x.com/i/web/status/444555666'),
    );
    expect(busyReply).toContain('3 X video downloads in progress');

    const statusReply = await runUpdate(
      enabled,
      messageUpdate('/xvideo status'),
    );
    expect(statusReply).toContain('123456 — PENDING');
    expect(statusReply).toContain('9876543210 — PENDING');
  });

  test('enqueues idempotently by sourceKey', async () => {
    const harness = buildHarness({ enabled: true });
    const owner = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId, timezone: 'Asia/Tashkent' },
    });
    const ctx = {
      ownerId: owner.id,
      requestId: `${botId}:777`,
      sourceKey: `${botId}:777:xvideo`,
      receivedAt: new Date(),
      timezone: 'Asia/Tashkent',
    };

    const first = await embedded.db.$transaction((tx) =>
      harness.xVideo.enqueue(
        tx,
        ctx,
        { botId, chatId: ownerTelegramId },
        'https://x.com/jack/status/123456',
      ),
    );
    const second = await embedded.db.$transaction((tx) =>
      harness.xVideo.enqueue(
        tx,
        ctx,
        { botId, chatId: ownerTelegramId },
        'https://x.com/jack/status/123456',
      ),
    );

    expect(first).toContain('Queued X video');
    expect(second).toContain('Already queued X video');
    expect(await embedded.db.xVideoJob.count()).toBe(1);
  });

  test('processes delivery, resumes multi-part retry without resending, and invokes cleanup()', async () => {
    const cleanup = jest.fn(async () => undefined);
    const result: XVideoResult = {
      title: 'Demo Launch Video',
      author: '@demo',
      durationSeconds: 95,
      parts: [
        {
          filePath: '/tmp/xvid1.mp4',
          fileName: 'demo-launch-video-123456-part1of2.mp4',
          partNumber: 1,
          totalParts: 2,
          durationSeconds: 50,
          width: 1280,
          height: 720,
          sizeBytes: 25_000_000,
          caption: 'Part 1/2 — Demo Launch Video',
        },
        {
          filePath: '/tmp/xvid2.mp4',
          fileName: 'demo-launch-video-123456-part2of2.mp4',
          partNumber: 2,
          totalParts: 2,
          durationSeconds: 45,
          width: 1280,
          height: 720,
          sizeBytes: 22_000_000,
          caption: 'Part 2/2 — Demo Launch Video',
        },
      ],
      cleanup,
    };

    const runner: XVideoRunner = {
      extract: jest.fn(async () => result),
    };
    const harness = buildHarness({ enabled: true, runner });
    await runUpdate(
      harness,
      messageUpdate('/xvideo https://x.com/demo/status/123456'),
    );

    let failSecondPart = true;
    const delivered: Array<{ chatId: string; part: XVideoPart }> = [];
    const processed1 = await harness.xVideo.processNext(
      botId,
      async (chatId, part) => {
        if (part.partNumber === 2 && failSecondPart) {
          failSecondPart = false;
          throw new Error('TELEGRAM_TEMP_ERROR');
        }
        delivered.push({ chatId, part });
      },
    );
    expect(processed1).toBe(true);
    expect(delivered.map((d) => d.part.partNumber)).toEqual([1]);
    expect(cleanup).toHaveBeenCalledTimes(1);

    const midJob = await embedded.db.xVideoJob.findFirstOrThrow();
    expect(midJob.status).toBe('PENDING');
    expect(midJob.partsSent).toBe(1);
    expect(midJob.partsTotal).toBe(2);

    const processed2 = await harness.xVideo.processNext(
      botId,
      async (chatId, part) => {
        delivered.push({ chatId, part });
      },
    );
    expect(processed2).toBe(true);
    expect(delivered.map((d) => d.part.partNumber)).toEqual([1, 2]);
    expect(delivered[0]).toEqual({
      chatId: ownerTelegramId,
      part: result.parts[0],
    });
    expect(delivered[1]).toEqual({
      chatId: ownerTelegramId,
      part: result.parts[1],
    });
    expect(cleanup).toHaveBeenCalledTimes(2);

    const doneJob = await embedded.db.xVideoJob.findFirstOrThrow();
    expect(doneJob.status).toBe('SUCCEEDED');
    expect(doneJob.title).toBe('Demo Launch Video');
    expect(doneJob.durationSeconds).toBe(95);
    expect(doneJob.partsTotal).toBe(2);
    expect(doneJob.partsSent).toBe(2);
    expect(doneJob.leaseToken).toBeNull();
    expect(doneJob.leaseUntil).toBeNull();

    const statusText = await runUpdate(
      harness,
      messageUpdate('/xvideo status'),
    );
    expect(statusText).toContain(
      'Demo Launch Video (123456) — SUCCEEDED — 2/2 parts',
    );
  });

  test('marks FAILED and queues OutboundMessage on terminal error', async () => {
    const runner: XVideoRunner = {
      extract: jest.fn(async () => {
        throw new UserError(
          'X_VIDEO_NO_MEDIA',
          'This X post does not contain a downloadable video.',
        );
      }),
    };
    const harness = buildHarness({ enabled: true, runner });
    await runUpdate(
      harness,
      messageUpdate('/xvideo https://x.com/demo/status/123456'),
    );
    const job = await embedded.db.xVideoJob.findFirstOrThrow();

    const processed = await harness.xVideo.processNext(
      botId,
      async () => undefined,
    );
    expect(processed).toBe(true);

    const failedJob = await embedded.db.xVideoJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(failedJob.status).toBe('FAILED');
    expect(failedJob.lastError).toBe('X_VIDEO_NO_MEDIA');
    expect(failedJob.leaseToken).toBeNull();

    const failMsg = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: `xvideo:fail:${job.id}` },
    });
    expect(failMsg.ownerId).toBe(job.ownerId);
    expect(failMsg.text).toContain(
      'Could not download X video (123456): This X post does not contain a downloadable video.',
    );
  });

  test('enforces owner isolation before download, before each part delivery, and on status', async () => {
    const cleanup = jest.fn(async () => undefined);
    const extractMock = jest.fn(async (): Promise<XVideoResult> => ({
      title: 'Owner Isolation Video',
      author: '@owner',
      durationSeconds: 30,
      parts: [
        {
          filePath: '/tmp/xp1.mp4',
          fileName: 'xp1.mp4',
          partNumber: 1,
          totalParts: 2,
          durationSeconds: 15,
          width: 720,
          height: 720,
          sizeBytes: 1000,
          caption: 'Part 1/2',
        },
        {
          filePath: '/tmp/xp2.mp4',
          fileName: 'xp2.mp4',
          partNumber: 2,
          totalParts: 2,
          durationSeconds: 15,
          width: 720,
          height: 720,
          sizeBytes: 1000,
          caption: 'Part 2/2',
        },
      ],
      cleanup,
    }));

    const harness = buildHarness({
      enabled: true,
      allowedUsers: `${ownerTelegramId},${secondTelegramId}`,
      runner: { extract: extractMock },
    });

    // User 1 queues a job; User 2 cannot see it via /xvideo status.
    await runUpdate(
      harness,
      messageUpdate(
        '/xvideo https://x.com/demo/status/123456',
        ownerTelegramId,
      ),
    );
    const user2Status = await runUpdate(
      harness,
      messageUpdate('/xvideo status', secondTelegramId),
    );
    expect(user2Status).toContain('No X video jobs yet');

    // Revoking User 1 before download blocks extraction completely.
    await embedded.db.user.update({
      where: { telegramId: ownerTelegramId },
      data: { active: false },
    });
    const job1 = await embedded.db.xVideoJob.findFirstOrThrow();
    await harness.xVideo.processNext(botId, async () => undefined);
    expect(extractMock).not.toHaveBeenCalled();
    const job1After = await embedded.db.xVideoJob.findUniqueOrThrow({
      where: { id: job1.id },
    });
    expect(job1After.status).toBe('FAILED');
    expect(job1After.lastError).toBe('FORBIDDEN');
    expect(
      await embedded.db.outboundMessage.findUnique({
        where: { operationKey: `xvideo:fail:${job1.id}` },
      }),
    ).toBeNull();

    // Re-activate User 1, queue another job, and revoke between part 1 and part 2.
    await embedded.db.user.update({
      where: { telegramId: ownerTelegramId },
      data: { active: true },
    });
    await runUpdate(
      harness,
      messageUpdate(
        '/xvideo https://x.com/demo/status/9876543210',
        ownerTelegramId,
      ),
    );
    const sent: number[] = [];
    await harness.xVideo.processNext(botId, async (_chatId, part) => {
      sent.push(part.partNumber);
      await embedded.db.user.update({
        where: { telegramId: ownerTelegramId },
        data: { active: false },
      });
    });
    expect(sent).toEqual([1]);
    expect(cleanup).toHaveBeenCalledTimes(1);
    const job2 = await embedded.db.xVideoJob.findFirstOrThrow({
      where: { statusId: '9876543210' },
    });
    expect(job2.status).toBe('FAILED');
    expect(job2.lastError).toBe('FORBIDDEN');
    expect(job2.partsSent).toBe(1);
    expect(
      await embedded.db.outboundMessage.findUnique({
        where: { operationKey: `xvideo:fail:${job2.id}` },
      }),
    ).toBeNull();
  });
});
