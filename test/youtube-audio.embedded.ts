import 'reflect-metadata';
import { jest } from '@jest/globals';
import type { Update } from 'grammy/types';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { Authorization } from '../src/auth/auth.js';
import { UserError } from '../src/common/errors.js';
import { JsonLogger } from '../src/common/logger.js';
import { YoutubeAudioService } from '../src/media/youtube-audio.js';
import type {
  YoutubeAudioResult,
  YoutubeAudioRunner,
} from '../src/media/youtube-runner.js';
import { NoteService } from '../src/notes/notes.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { TaskService } from '../src/tasks/tasks.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { Inbox } from '../src/telegram/inbox.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('YouTube podcast audio extraction (embedded PostgreSQL)', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  const botId = '123456';
  const ownerTelegramId = '123456789';
  const secondTelegramId = '987654321';

  function buildHarness(options?: {
    enabled?: boolean;
    allowedUsers?: string;
    runner?: YoutubeAudioRunner;
  }) {
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: options?.allowedUsers ?? ownerTelegramId,
      TELEGRAM_BOT_TOKEN: `${botId}:ABCDEFGHIJKLMNOPQRSTUVWXYZ`,
      YOUTUBE_AUDIO_ENABLED: options?.enabled === false ? 'false' : 'true',
      YOUTUBE_AUDIO_BITRATE_KBPS: '48',
    });
    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const tasks = new TaskService(auth);
    const notes = new NoteService(auth);
    const reminders = new ReminderService(auth, config, embedded.db);
    const actions = new ActionExecutor(tasks, notes, reminders);
    const inbox = new Inbox(embedded.db, auth, config);
    const runner: YoutubeAudioRunner = options?.runner ?? {
      extract: jest.fn(async () => {
        throw new Error('NOT_CONFIGURED');
      }),
    };
    const youtubeAudio = new YoutubeAudioService(
      config,
      embedded.db,
      auth,
      logger,
      runner,
    );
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
      youtubeAudio,
    );
    return {
      inbox,
      dispatcher,
      youtubeAudio,
      orchestrator,
      runner,
    };
  }

  let updateCounter = 500;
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
      'TRUNCATE "YoutubeAudioJob", "OutboundMessage", "TelegramUpdate", "TelegramPollingState", "ExecutionRecord", "PendingAction", "User" CASCADE',
    );
  });

  afterAll(async () => {
    await embedded.close();
  });

  test('enforces SQL CHECK constraints on YoutubeAudioJob', async () => {
    const user = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId, timezone: 'Asia/Tashkent' },
    });

    await expect(
      embedded.db.youtubeAudioJob.create({
        data: {
          ownerId: user.id,
          botId,
          chatId: ownerTelegramId,
          videoId: 'bad',
          canonicalUrl: 'https://www.youtube.com/watch?v=bad',
          sourceKey: 'check-1',
        },
      }),
    ).rejects.toThrow();

    await expect(
      embedded.db.youtubeAudioJob.create({
        data: {
          ownerId: user.id,
          botId,
          chatId: ownerTelegramId,
          videoId: 'dQw4w9WgXcQ',
          canonicalUrl: 'https://evil.com/watch?v=dQw4w9WgXcQ',
          sourceKey: 'check-2',
        },
      }),
    ).rejects.toThrow();

    await expect(
      embedded.db.youtubeAudioJob.create({
        data: {
          ownerId: user.id,
          botId,
          chatId: ownerTelegramId,
          videoId: 'dQw4w9WgXcQ',
          canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          partsTotal: 0,
          sourceKey: 'check-3',
        },
      }),
    ).rejects.toThrow();
  });

  test('routes /ytaudio and bare YouTube links deterministically without AI calls', async () => {
    const disabled = buildHarness({ enabled: false });
    const disabledReply = await runUpdate(
      disabled,
      messageUpdate('/ytaudio https://youtu.be/dQw4w9WgXcQ'),
    );
    expect(disabledReply).toContain('disabled');
    expect(await embedded.db.youtubeAudioJob.count()).toBe(0);

    // When disabled, bare YouTube links still pass to orchestrator normally.
    const bareWhileDisabled = await runUpdate(
      disabled,
      messageUpdate('https://youtu.be/dQw4w9WgXcQ'),
    );
    expect(bareWhileDisabled).toBe('orchestrator-called');
    expect(disabled.orchestrator.prepare).toHaveBeenCalledTimes(1);

    const enabled = buildHarness({ enabled: true });

    const usageReply = await runUpdate(enabled, messageUpdate('/ytaudio'));
    expect(usageReply).toContain('Use /ytaudio');

    const badUrlReply = await runUpdate(
      enabled,
      messageUpdate('/ytaudio https://evil.com/watch?v=dQw4w9WgXcQ'),
    );
    expect(badUrlReply).toContain('valid HTTPS YouTube video link');

    const cmdReply = await runUpdate(
      enabled,
      messageUpdate(
        '/ytaudio https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=99',
      ),
    );
    expect(cmdReply).toContain('Queued YouTube audio for dQw4w9WgXcQ');
    expect(cmdReply).toContain('48 kbps');

    const bareReply = await runUpdate(
      enabled,
      messageUpdate('https://youtu.be/abc_DEF-123'),
    );
    expect(bareReply).toContain('Queued YouTube audio for abc_DEF-123');
    // Bare YouTube link auto-trigger must not invoke the AI orchestrator.
    expect(enabled.orchestrator.prepare).not.toHaveBeenCalled();

    const jobs = await embedded.db.youtubeAudioJob.findMany({
      orderBy: { createdAt: 'asc' },
    });
    expect(jobs).toHaveLength(2);
    expect(jobs[0]?.canonicalUrl).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(jobs[1]?.canonicalUrl).toBe(
      'https://www.youtube.com/watch?v=abc_DEF-123',
    );

    // Enqueueing a 3rd succeeds; 4th hits concurrent active limit of 3.
    await runUpdate(
      enabled,
      messageUpdate('/ytaudio https://www.youtube.com/live/12345678901'),
    );
    const busyReply = await runUpdate(
      enabled,
      messageUpdate('/ytaudio https://www.youtube.com/shorts/99999999999'),
    );
    expect(busyReply).toContain('3 YouTube audio extractions in progress');

    const statusReply = await runUpdate(
      enabled,
      messageUpdate('/ytaudio status'),
    );
    expect(statusReply).toContain('dQw4w9WgXcQ — PENDING');
    expect(statusReply).toContain('abc_DEF-123 — PENDING');
  });

  test('enqueues idempotently by sourceKey', async () => {
    const harness = buildHarness({ enabled: true });
    const owner = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId, timezone: 'Asia/Tashkent' },
    });
    const ctx = {
      ownerId: owner.id,
      requestId: `${botId}:777`,
      sourceKey: `${botId}:777:ytaudio`,
      receivedAt: new Date(),
      timezone: 'Asia/Tashkent',
    };

    const first = await embedded.db.$transaction((tx) =>
      harness.youtubeAudio.enqueue(
        tx,
        ctx,
        { botId, chatId: ownerTelegramId },
        'https://youtu.be/dQw4w9WgXcQ',
      ),
    );
    const second = await embedded.db.$transaction((tx) =>
      harness.youtubeAudio.enqueue(
        tx,
        ctx,
        { botId, chatId: ownerTelegramId },
        'https://youtu.be/dQw4w9WgXcQ',
      ),
    );

    expect(first).toContain('Queued YouTube audio');
    expect(second).toContain('Already queued YouTube audio');
    expect(await embedded.db.youtubeAudioJob.count()).toBe(1);
  });

  test('processes 5-hour 3-part podcast, resumes partial retry, and invokes cleanup()', async () => {
    const cleanup = jest.fn(async () => undefined);
    const result: YoutubeAudioResult = {
      title: 'Five Hour Podcast',
      performer: 'Podcast Host',
      durationSeconds: 18000,
      parts: [
        {
          filePath: '/tmp/part1.mp3',
          fileName: 'five-hour-podcast-dQw4w9WgXcQ-part1of3.mp3',
          partNumber: 1,
          totalParts: 3,
          durationSeconds: 7340,
          sizeBytes: 44040000,
          title: '[1/3] Five Hour Podcast',
          performer: 'Podcast Host',
          caption: 'Part 1/3 — Five Hour Podcast',
        },
        {
          filePath: '/tmp/part2.mp3',
          fileName: 'five-hour-podcast-dQw4w9WgXcQ-part2of3.mp3',
          partNumber: 2,
          totalParts: 3,
          durationSeconds: 7340,
          sizeBytes: 44040000,
          title: '[2/3] Five Hour Podcast',
          performer: 'Podcast Host',
          caption: 'Part 2/3 — Five Hour Podcast',
        },
        {
          filePath: '/tmp/part3.mp3',
          fileName: 'five-hour-podcast-dQw4w9WgXcQ-part3of3.mp3',
          partNumber: 3,
          totalParts: 3,
          durationSeconds: 3320,
          sizeBytes: 19920000,
          title: '[3/3] Five Hour Podcast',
          performer: 'Podcast Host',
          caption: 'Part 3/3 — Five Hour Podcast',
        },
      ],
      cleanup,
    };

    const runner: YoutubeAudioRunner = {
      extract: jest.fn(async () => result),
    };
    const harness = buildHarness({ enabled: true, runner });
    await runUpdate(
      harness,
      messageUpdate('/ytaudio https://youtu.be/dQw4w9WgXcQ'),
    );

    // First run fails transiently while sending part 2.
    let failSecondPart = true;
    const sentParts: number[] = [];
    const processed1 = await harness.youtubeAudio.processNext(
      botId,
      async (_chatId, part) => {
        if (part.partNumber === 2 && failSecondPart) {
          failSecondPart = false;
          throw new Error('TELEGRAM_TEMP_ERROR');
        }
        sentParts.push(part.partNumber);
      },
    );
    expect(processed1).toBe(true);
    expect(sentParts).toEqual([1]);
    expect(cleanup).toHaveBeenCalledTimes(1);

    const midJob = await embedded.db.youtubeAudioJob.findFirstOrThrow();
    expect(midJob.status).toBe('PENDING');
    expect(midJob.partsSent).toBe(1);
    expect(midJob.partsTotal).toBe(3);

    // Second run skips part 1 and delivers parts 2 and 3.
    const processed2 = await harness.youtubeAudio.processNext(
      botId,
      async (_chatId, part) => {
        sentParts.push(part.partNumber);
      },
    );
    expect(processed2).toBe(true);
    expect(sentParts).toEqual([1, 2, 3]);
    expect(cleanup).toHaveBeenCalledTimes(2);

    const doneJob = await embedded.db.youtubeAudioJob.findFirstOrThrow();
    expect(doneJob.status).toBe('SUCCEEDED');
    expect(doneJob.title).toBe('Five Hour Podcast');
    expect(doneJob.durationSeconds).toBe(18000);
    expect(doneJob.partsTotal).toBe(3);
    expect(doneJob.partsSent).toBe(3);
    expect(doneJob.leaseToken).toBeNull();
    expect(doneJob.leaseUntil).toBeNull();

    const statusText = await runUpdate(
      harness,
      messageUpdate('/ytaudio status'),
    );
    expect(statusText).toContain(
      'Five Hour Podcast (dQw4w9WgXcQ) — SUCCEEDED — 3/3 parts',
    );
  });

  test('marks FAILED and queues OutboundMessage on terminal error', async () => {
    const runner: YoutubeAudioRunner = {
      extract: jest.fn(async () => {
        throw new UserError(
          'YOUTUBE_UNAVAILABLE',
          'This YouTube video is private or unavailable.',
        );
      }),
    };
    const harness = buildHarness({ enabled: true, runner });
    await runUpdate(
      harness,
      messageUpdate('/ytaudio https://youtu.be/dQw4w9WgXcQ'),
    );
    const job = await embedded.db.youtubeAudioJob.findFirstOrThrow();

    const processed = await harness.youtubeAudio.processNext(
      botId,
      async () => undefined,
    );
    expect(processed).toBe(true);

    const failedJob = await embedded.db.youtubeAudioJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(failedJob.status).toBe('FAILED');
    expect(failedJob.lastError).toBe('YOUTUBE_UNAVAILABLE');
    expect(failedJob.leaseToken).toBeNull();

    const failMsg = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: `ytaudio:fail:${job.id}` },
    });
    expect(failMsg.ownerId).toBe(job.ownerId);
    expect(failMsg.text).toContain(
      'Could not extract YouTube audio (dQw4w9WgXcQ): This YouTube video is private or unavailable.',
    );
  });

  test('enforces owner isolation before download, before each part delivery, and on status', async () => {
    const cleanup = jest.fn(async () => undefined);
    const extractMock = jest.fn(async (): Promise<YoutubeAudioResult> => ({
      title: 'Owner Isolation Test',
      performer: 'Host',
      durationSeconds: 600,
      parts: [
        {
          filePath: '/tmp/p1.mp3',
          fileName: 'p1.mp3',
          partNumber: 1,
          totalParts: 2,
          durationSeconds: 300,
          sizeBytes: 1000,
          title: '[1/2] Owner Isolation Test',
          performer: 'Host',
          caption: 'Part 1/2',
        },
        {
          filePath: '/tmp/p2.mp3',
          fileName: 'p2.mp3',
          partNumber: 2,
          totalParts: 2,
          durationSeconds: 300,
          sizeBytes: 1000,
          title: '[2/2] Owner Isolation Test',
          performer: 'Host',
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

    // User 1 queues a job; User 2 cannot see it via /ytaudio status.
    await runUpdate(
      harness,
      messageUpdate('/ytaudio https://youtu.be/dQw4w9WgXcQ', ownerTelegramId),
    );
    const user2Status = await runUpdate(
      harness,
      messageUpdate('/ytaudio status', secondTelegramId),
    );
    expect(user2Status).toContain('No YouTube audio jobs yet');

    // Revoking User 1 before download blocks extraction completely.
    await embedded.db.user.update({
      where: { telegramId: ownerTelegramId },
      data: { active: false },
    });
    const job1 = await embedded.db.youtubeAudioJob.findFirstOrThrow();
    await harness.youtubeAudio.processNext(botId, async () => undefined);
    expect(extractMock).not.toHaveBeenCalled();
    const job1After = await embedded.db.youtubeAudioJob.findUniqueOrThrow({
      where: { id: job1.id },
    });
    expect(job1After.status).toBe('FAILED');
    expect(job1After.lastError).toBe('FORBIDDEN');
    expect(
      await embedded.db.outboundMessage.findUnique({
        where: { operationKey: `ytaudio:fail:${job1.id}` },
      }),
    ).toBeNull();

    // Re-activate User 1, queue another job, and revoke between part 1 and part 2.
    await embedded.db.user.update({
      where: { telegramId: ownerTelegramId },
      data: { active: true },
    });
    await runUpdate(
      harness,
      messageUpdate('/ytaudio https://youtu.be/abc_DEF-123', ownerTelegramId),
    );
    const sent: number[] = [];
    await harness.youtubeAudio.processNext(botId, async (_chatId, part) => {
      sent.push(part.partNumber);
      await embedded.db.user.update({
        where: { telegramId: ownerTelegramId },
        data: { active: false },
      });
    });
    expect(sent).toEqual([1]);
    expect(cleanup).toHaveBeenCalledTimes(1);
    const job2 = await embedded.db.youtubeAudioJob.findFirstOrThrow({
      where: { videoId: 'abc_DEF-123' },
    });
    expect(job2.status).toBe('FAILED');
    expect(job2.lastError).toBe('FORBIDDEN');
    expect(job2.partsSent).toBe(1);
  });
});
