import {
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Queue, Worker, type RedisOptions } from 'bullmq';
import { setTimeout as delay } from 'node:timers/promises';
import { AppConfig } from '../config/config.js';
import { Database } from '../database/database.js';
import { JsonLogger } from '../common/logger.js';
import { ReminderService } from './reminders.js';

export function redisOptions(
  connectionString: string,
  worker = false,
): RedisOptions {
  const url = new URL(connectionString);
  if (!['redis:', 'rediss:'].includes(url.protocol))
    throw new Error('INVALID_REDIS_URL');
  const db = Number(url.pathname.slice(1) || '0');
  if (!Number.isInteger(db) || db < 0)
    throw new Error('INVALID_REDIS_DATABASE');
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port || 6379),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db,
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
    connectTimeout: 3000,
    maxRetriesPerRequest: worker ? null : 1,
    enableOfflineQueue: worker,
    retryStrategy: (attempt: number) => Math.min(5000, attempt * 500),
  };
}

@Injectable()
export class ReminderScheduler
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private queue?: Queue<{ id: string }>;
  private worker?: Worker<{ id: string }>;
  private readonly stop = new AbortController();
  private loop?: Promise<void>;
  private lastSuccess = 0;

  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly reminders: ReminderService,
    private readonly logger: JsonLogger,
  ) {}

  get readiness(): { enabled: boolean; ready: boolean } {
    const enabled =
      this.config.values.REMINDERS_ENABLED &&
      !!this.config.values.TELEGRAM_BOT_TOKEN;
    return {
      enabled,
      ready:
        !enabled ||
        (this.worker?.isRunning() === true &&
          Date.now() - this.lastSuccess <
            this.config.values.REMINDER_RECONCILE_MS * 3 + 10000),
    };
  }

  onApplicationBootstrap(): void {
    if (!this.readiness.enabled) return;
    const prefix = `${this.config.values.QUEUE_PREFIX}-${this.config.values.NODE_ENV}`;
    this.queue = new Queue<{ id: string }>('reminders', {
      prefix,
      connection: redisOptions(this.config.values.REDIS_URL),
    });
    this.worker = new Worker<{ id: string }>(
      'reminders',
      async (job) => {
        await this.reminders.materialize(job.data.id);
      },
      {
        prefix,
        connection: redisOptions(this.config.values.REDIS_URL, true),
        concurrency: 2,
      },
    );
    this.queue.on('error', (error: Error) => {
      this.lastSuccess = 0;
      this.logger.diagnostic('reminder_queue_error', error);
    });
    this.worker.on('error', (error: Error) => {
      this.lastSuccess = 0;
      this.logger.diagnostic('reminder_worker_error', error);
    });
    this.worker.on('failed', (job, error) =>
      this.logger.diagnostic('reminder_job_failed', error, job?.id),
    );
    this.loop = this.reconcileLoop();
  }

  async reconcile(): Promise<void> {
    if (!this.queue) return;
    // Backups omit transient delivery rows; retain the durable reminder intent.
    await this.db.reminder.updateMany({
      where: {
        status: 'READY',
        outbound: { none: { status: { in: ['PENDING', 'PROCESSING'] } } },
      },
      data: { status: 'SCHEDULED' },
    });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.queue.waitUntilReady(),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(
            () => reject(new Error('REDIS_NOT_READY')),
            3000,
          );
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    let cursor: string | undefined;
    do {
      const rows = await this.db.reminder.findMany({
        where: { status: 'SCHEDULED' },
        orderBy: { id: 'asc' },
        take: 100,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const row of rows) {
        if (this.stop.signal.aborted) return;
        // The PostgreSQL row is the durable scheduling intent. Redis is a
        // reconstructible projection, keyed by stable reminder ID.
        await this.queue.add(
          'deliver',
          { id: row.id },
          {
            jobId: row.id,
            delay: Math.max(0, row.dueAt.getTime() - Date.now()),
            attempts: 5,
            backoff: { type: 'exponential', delay: 1000 },
            removeOnComplete: true,
            removeOnFail: true,
          },
        );
      }
      cursor = rows.length === 100 ? rows[rows.length - 1]!.id : undefined;
    } while (cursor && !this.stop.signal.aborted);
    this.lastSuccess = Date.now();
  }

  private async reconcileLoop(): Promise<void> {
    while (!this.stop.signal.aborted) {
      try {
        await this.reconcile();
      } catch (error) {
        this.lastSuccess = 0;
        this.logger.diagnostic('reminder_reconciliation_failed', error);
      }
      await delay(this.config.values.REMINDER_RECONCILE_MS, undefined, {
        signal: this.stop.signal,
      }).catch(() => undefined);
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stop.abort();
    await this.loop;
    await this.worker?.close();
    await this.queue?.close();
  }
}
