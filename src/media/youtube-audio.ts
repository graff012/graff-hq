import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma, YoutubeAudioJob } from '../generated/prisma/client.js';
import { Authorization } from '../auth/auth.js';
import { UserError, errorCode } from '../common/errors.js';
import { JsonLogger } from '../common/logger.js';
import { AppConfig } from '../config/config.js';
import { Database } from '../database/database.js';
import type { RequestContext } from '../tasks/contracts.js';
import {
  YOUTUBE_AUDIO_RUNNER,
  type YoutubeAudioPart,
  type YoutubeAudioResult,
  type YoutubeAudioRunner,
} from './youtube-runner.js';
import { parseYoutubeUrl } from './youtube-url.js';

export type SendAudioFn = (
  chatId: string,
  part: YoutubeAudioPart,
) => Promise<void>;

const MAX_ACTIVE_JOBS_PER_OWNER = 3;
const MAX_ATTEMPTS = 3;

@Injectable()
export class YoutubeAudioService {
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly logger: JsonLogger,
    @Inject(YOUTUBE_AUDIO_RUNNER) private readonly runner: YoutubeAudioRunner,
  ) {}

  get enabled(): boolean {
    return this.config.values.YOUTUBE_AUDIO_ENABLED;
  }

  async enqueue(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    target: { botId: string; chatId: string },
    rawUrl: string,
  ): Promise<string> {
    await this.auth.requireOwner(tx, ctx.ownerId);
    if (!this.enabled) {
      throw new UserError(
        'YOUTUBE_AUDIO_DISABLED',
        'YouTube audio extraction is disabled. Set YOUTUBE_AUDIO_ENABLED=true in .env to enable it.',
      );
    }
    const parsed = parseYoutubeUrl(rawUrl);
    if (!parsed) {
      throw new UserError(
        'INVALID_YOUTUBE_URL',
        'Please send a valid HTTPS YouTube video link (youtube.com/watch?v=... or youtu.be/...).',
      );
    }

    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${ctx.ownerId}::uuid FOR UPDATE`;

    const existing = await tx.youtubeAudioJob.findUnique({
      where: { sourceKey: ctx.requestId },
    });
    if (existing) {
      return `Already queued YouTube audio for ${existing.videoId}. I will send the audio here when ready.`;
    }

    const activeCount = await tx.youtubeAudioJob.count({
      where: {
        ownerId: ctx.ownerId,
        status: { in: ['PENDING', 'PROCESSING'] },
      },
    });
    if (activeCount >= MAX_ACTIVE_JOBS_PER_OWNER) {
      throw new UserError(
        'YOUTUBE_QUEUE_BUSY',
        `You already have ${MAX_ACTIVE_JOBS_PER_OWNER} YouTube audio extractions in progress. Please wait for one to finish.`,
      );
    }

    await tx.youtubeAudioJob.create({
      data: {
        ownerId: ctx.ownerId,
        botId: target.botId,
        chatId: target.chatId,
        videoId: parsed.videoId,
        canonicalUrl: parsed.canonicalUrl,
        status: 'PENDING',
        sourceKey: ctx.requestId,
      },
    });

    return `Queued YouTube audio for ${parsed.videoId}. Extracting ${this.config.values.YOUTUBE_AUDIO_BITRATE_KBPS} kbps mono MP3 (auto-split <=45 MB for long podcasts) — I will send the audio here when ready.`;
  }

  async status(tx: Prisma.TransactionClient, ownerId: string): Promise<string> {
    await this.auth.requireOwner(tx, ownerId);
    const jobs = await tx.youtubeAudioJob.findMany({
      where: { ownerId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 5,
    });
    if (!jobs.length) {
      return 'No YouTube audio jobs yet. Send /ytaudio <youtube-url> to extract podcast audio.';
    }
    return jobs
      .map((job) => {
        const label = job.title ? `${job.title} (${job.videoId})` : job.videoId;
        const progress =
          job.partsTotal !== null
            ? ` — ${job.partsSent}/${job.partsTotal} parts`
            : '';
        const err =
          job.status === 'FAILED' && job.lastError ? ` [${job.lastError}]` : '';
        return `• ${label} — ${job.status}${progress}${err}`;
      })
      .join('\n');
  }

  async claimNext(
    botId: string,
  ): Promise<{ job: YoutubeAudioJob; token: string } | null> {
    const token = randomUUID();
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      UPDATE "YoutubeAudioJob"
      SET "status" = 'PROCESSING',
          "leaseToken" = ${token},
          "leaseUntil" = NOW() + INTERVAL '120 seconds',
          "attempts" = "attempts" + 1,
          "updatedAt" = NOW()
      WHERE "id" = (
        SELECT "id" FROM "YoutubeAudioJob"
        WHERE "botId" = ${botId}
          AND ("status" = 'PENDING' OR ("status" = 'PROCESSING' AND "leaseUntil" < NOW()))
          AND "attempts" < ${MAX_ATTEMPTS}
        ORDER BY "createdAt", "id"
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING "id"`;
    if (!rows[0]) return null;
    const job = await this.db.youtubeAudioJob.findUniqueOrThrow({
      where: { id: rows[0].id },
    });
    return { job, token };
  }

  async renewLease(id: string, token: string): Promise<boolean> {
    const now = new Date();
    const updated = await this.db.youtubeAudioJob.updateMany({
      where: {
        id,
        leaseToken: token,
        status: 'PROCESSING',
        leaseUntil: { gt: now },
      },
      data: { leaseUntil: new Date(now.getTime() + 120000) },
    });
    return updated.count === 1;
  }

  async processNext(
    botId: string,
    sendAudio: SendAudioFn,
    isActive?: () => boolean,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (isActive?.() === false || signal?.aborted) return false;
    const claimed = await this.claimNext(botId);
    if (!claimed) return false;
    const { job, token } = claimed;

    let renewing = false;
    const heartbeat = setInterval(() => {
      if (renewing) return;
      renewing = true;
      void this.renewLease(job.id, token)
        .catch((error: unknown) =>
          this.logger.diagnostic(
            'youtube_audio_lease_renewal_failed',
            error,
            job.id,
          ),
        )
        .finally(() => {
          renewing = false;
        });
    }, 30000);
    heartbeat.unref();

    let result: YoutubeAudioResult | undefined;
    try {
      await this.auth.requireOwner(this.db, job.ownerId);
      if (!this.enabled) {
        throw new UserError(
          'YOUTUBE_AUDIO_DISABLED',
          'YouTube audio extraction was disabled before processing.',
        );
      }

      result = await this.runner.extract(
        job.canonicalUrl,
        job.videoId,
        {
          bitrateKbps: this.config.values.YOUTUBE_AUDIO_BITRATE_KBPS,
          maxHours: this.config.values.YOUTUBE_AUDIO_MAX_HOURS,
          maxDownloadMb: this.config.values.YOUTUBE_AUDIO_MAX_DOWNLOAD_MB,
          timeoutMs: this.config.values.YOUTUBE_AUDIO_TIMEOUT_MS,
          cookiesPath: this.config.values.YOUTUBE_COOKIES_PATH,
        },
        signal,
      );

      const metaUpdated = await this.db.youtubeAudioJob.updateMany({
        where: { id: job.id, leaseToken: token, status: 'PROCESSING' },
        data: {
          title: result.title.slice(0, 300),
          durationSeconds: result.durationSeconds,
          partsTotal: result.parts.length,
        },
      });
      if (!metaUpdated.count) {
        throw new UserError('STALE_LEASE', 'YouTube audio lease expired.');
      }

      for (const part of result.parts) {
        if (isActive?.() === false || signal?.aborted) {
          throw new UserError(
            'YOUTUBE_CANCELLED',
            'YouTube audio delivery stopped during shutdown.',
          );
        }
        await this.auth.requireOwner(this.db, job.ownerId);
        if (part.partNumber <= job.partsSent) continue;

        await sendAudio(job.chatId, part);

        const partUpdated = await this.db.youtubeAudioJob.updateMany({
          where: { id: job.id, leaseToken: token, status: 'PROCESSING' },
          data: { partsSent: part.partNumber },
        });
        if (!partUpdated.count) {
          throw new UserError('STALE_LEASE', 'YouTube audio lease expired.');
        }
      }

      await this.db.youtubeAudioJob.updateMany({
        where: { id: job.id, leaseToken: token, status: 'PROCESSING' },
        data: {
          status: 'SUCCEEDED',
          leaseToken: null,
          leaseUntil: null,
          lastError: null,
        },
      });
    } catch (error) {
      const code = errorCode(error).slice(0, 120);
      this.logger.diagnostic('youtube_audio_job_failed', error, job.id);

      if (error instanceof UserError && error.code === 'STALE_LEASE') {
        return true;
      }

      const isUserError = error instanceof UserError;
      const terminal =
        (isUserError && error.code !== 'YOUTUBE_CANCELLED') ||
        job.attempts >= MAX_ATTEMPTS;

      if (terminal) {
        const friendly = isUserError
          ? error.friendly
          : 'YouTube audio extraction failed. Please try again later.';
        await this.db.$transaction(async (tx) => {
          const updated = await tx.youtubeAudioJob.updateMany({
            where: { id: job.id, leaseToken: token, status: 'PROCESSING' },
            data: {
              status: 'FAILED',
              lastError: code,
              leaseToken: null,
              leaseUntil: null,
            },
          });
          if (updated.count === 1 && code !== 'FORBIDDEN') {
            await tx.outboundMessage.upsert({
              where: { operationKey: `ytaudio:fail:${job.id}` },
              update: {},
              create: {
                operationKey: `ytaudio:fail:${job.id}`,
                botId: job.botId,
                ownerId: job.ownerId,
                chatId: job.chatId,
                text: `Could not extract YouTube audio (${job.videoId}): ${friendly}`,
              },
            });
          }
        });
      } else {
        await this.db.youtubeAudioJob.updateMany({
          where: { id: job.id, leaseToken: token, status: 'PROCESSING' },
          data: {
            status: 'PENDING',
            lastError: code,
            leaseToken: null,
            leaseUntil: null,
          },
        });
      }
    } finally {
      clearInterval(heartbeat);
      await result?.cleanup().catch(() => undefined);
    }
    return true;
  }
}
