import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma, XVideoJob } from '../generated/prisma/client.js';
import { Authorization } from '../auth/auth.js';
import { UserError, errorCode } from '../common/errors.js';
import { JsonLogger } from '../common/logger.js';
import { AppConfig } from '../config/config.js';
import { Database } from '../database/database.js';
import type { RequestContext } from '../tasks/contracts.js';
import {
  X_VIDEO_RUNNER,
  type XVideoPart,
  type XVideoResult,
  type XVideoRunner,
} from './x-video-runner.js';
import { parseXVideoUrl } from './x-video-url.js';

export type SendVideoFn = (chatId: string, part: XVideoPart) => Promise<void>;

const MAX_ACTIVE_JOBS_PER_OWNER = 3;
const MAX_ATTEMPTS = 3;

@Injectable()
export class XVideoService {
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly logger: JsonLogger,
    @Inject(X_VIDEO_RUNNER) private readonly runner: XVideoRunner,
  ) {}

  get enabled(): boolean {
    return this.config.values.X_VIDEO_ENABLED;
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
        'X_VIDEO_DISABLED',
        'X video download is disabled. Set X_VIDEO_ENABLED=true in .env to enable it.',
      );
    }
    const parsed = parseXVideoUrl(rawUrl);
    if (!parsed) {
      throw new UserError(
        'INVALID_X_VIDEO_URL',
        'Please send a valid HTTPS X (Twitter) post link (x.com/<user>/status/... or twitter.com/<user>/status/...).',
      );
    }

    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${ctx.ownerId}::uuid FOR UPDATE`;

    const existing = await tx.xVideoJob.findUnique({
      where: { sourceKey: ctx.requestId },
    });
    if (existing) {
      return `Already queued X video for ${existing.statusId}. I will send the video here when ready.`;
    }

    const activeCount = await tx.xVideoJob.count({
      where: {
        ownerId: ctx.ownerId,
        status: { in: ['PENDING', 'PROCESSING'] },
      },
    });
    if (activeCount >= MAX_ACTIVE_JOBS_PER_OWNER) {
      throw new UserError(
        'X_VIDEO_QUEUE_BUSY',
        `You already have ${MAX_ACTIVE_JOBS_PER_OWNER} X video downloads in progress. Please wait for one to finish.`,
      );
    }

    await tx.xVideoJob.create({
      data: {
        ownerId: ctx.ownerId,
        botId: target.botId,
        chatId: target.chatId,
        statusId: parsed.statusId,
        canonicalUrl: parsed.canonicalUrl,
        status: 'PENDING',
        sourceKey: ctx.requestId,
      },
    });

    return `Queued X video for ${parsed.statusId}. Downloading and preparing Telegram MP4 — I will send it here when ready.`;
  }

  async status(tx: Prisma.TransactionClient, ownerId: string): Promise<string> {
    await this.auth.requireOwner(tx, ownerId);
    const jobs = await tx.xVideoJob.findMany({
      where: { ownerId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 5,
    });
    if (!jobs.length) {
      return 'No X video jobs yet. Send /xvideo <x-url> to download a video from X.';
    }
    return jobs
      .map((job) => {
        const label = job.title
          ? `${job.title} (${job.statusId})`
          : job.statusId;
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
  ): Promise<{ job: XVideoJob; token: string } | null> {
    const token = randomUUID();
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      UPDATE "XVideoJob"
      SET "status" = 'PROCESSING',
          "leaseToken" = ${token},
          "leaseUntil" = NOW() + INTERVAL '120 seconds',
          "attempts" = "attempts" + 1,
          "updatedAt" = NOW()
      WHERE "id" = (
        SELECT "id" FROM "XVideoJob"
        WHERE "botId" = ${botId}
          AND ("status" = 'PENDING' OR ("status" = 'PROCESSING' AND "leaseUntil" < NOW()))
          AND "attempts" < ${MAX_ATTEMPTS}
        ORDER BY "createdAt", "id"
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING "id"`;
    if (!rows[0]) return null;
    const job = await this.db.xVideoJob.findUniqueOrThrow({
      where: { id: rows[0].id },
    });
    return { job, token };
  }

  async renewLease(id: string, token: string): Promise<boolean> {
    const now = new Date();
    const updated = await this.db.xVideoJob.updateMany({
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
    sendVideo: SendVideoFn,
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
          this.logger.diagnostic('x_video_lease_renewal_failed', error, job.id),
        )
        .finally(() => {
          renewing = false;
        });
    }, 30000);
    heartbeat.unref();

    let result: XVideoResult | undefined;
    try {
      await this.auth.requireOwner(this.db, job.ownerId);
      if (!this.enabled) {
        throw new UserError(
          'X_VIDEO_DISABLED',
          'X video download was disabled before processing.',
        );
      }

      result = await this.runner.extract(
        job.canonicalUrl,
        job.statusId,
        {
          maxMinutes: this.config.values.X_VIDEO_MAX_MINUTES,
          maxDownloadMb: this.config.values.X_VIDEO_MAX_DOWNLOAD_MB,
          timeoutMs: this.config.values.X_VIDEO_TIMEOUT_MS,
          cookiesPath: this.config.values.X_VIDEO_COOKIES_PATH,
        },
        signal,
      );

      const metaUpdated = await this.db.xVideoJob.updateMany({
        where: { id: job.id, leaseToken: token, status: 'PROCESSING' },
        data: {
          title: result.title.slice(0, 300),
          durationSeconds: result.durationSeconds,
          partsTotal: result.parts.length,
        },
      });
      if (!metaUpdated.count) {
        throw new UserError('STALE_LEASE', 'X video lease expired.');
      }

      for (const part of result.parts) {
        if (isActive?.() === false || signal?.aborted) {
          throw new UserError(
            'X_VIDEO_CANCELLED',
            'X video delivery stopped during shutdown.',
          );
        }
        await this.auth.requireOwner(this.db, job.ownerId);
        if (part.partNumber <= job.partsSent) continue;

        await sendVideo(job.chatId, part);

        const partUpdated = await this.db.xVideoJob.updateMany({
          where: { id: job.id, leaseToken: token, status: 'PROCESSING' },
          data: { partsSent: part.partNumber },
        });
        if (!partUpdated.count) {
          throw new UserError('STALE_LEASE', 'X video lease expired.');
        }
      }

      await this.db.xVideoJob.updateMany({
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
      this.logger.diagnostic('x_video_job_failed', error, job.id);

      if (error instanceof UserError && error.code === 'STALE_LEASE') {
        return true;
      }

      const isUserError = error instanceof UserError;
      const terminal =
        (isUserError && error.code !== 'X_VIDEO_CANCELLED') ||
        job.attempts >= MAX_ATTEMPTS;

      if (terminal) {
        const friendly = isUserError
          ? error.friendly
          : 'X video download failed. Please try again later.';
        await this.db.$transaction(async (tx) => {
          const updated = await tx.xVideoJob.updateMany({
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
              where: { operationKey: `xvideo:fail:${job.id}` },
              update: {},
              create: {
                operationKey: `xvideo:fail:${job.id}`,
                botId: job.botId,
                ownerId: job.ownerId,
                chatId: job.chatId,
                text: `Could not download X video (${job.statusId}): ${friendly}`,
              },
            });
          }
        });
      } else {
        await this.db.xVideoJob.updateMany({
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
