import {
  Injectable,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Bot, InputFile } from 'grammy';
import { Client } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { AppConfig } from '../config/config.js';
import { Database } from '../database/database.js';
import { JsonLogger } from '../common/logger.js';
import { Inbox } from './inbox.js';
import { Dispatcher } from './dispatcher.js';
import { Outbox } from './outbox.js';
import { Retention } from './retention.js';
import { buildTelegramInlineKeyboard } from './buttons.js';
import { telegramStartupRead } from './startup.js';
import { BriefingScheduler } from '../work/briefing-scheduler.js';
import { OperatorAlertService } from '../ops/operator-alerts.js';
import { YoutubeAudioService } from '../media/youtube-audio.js';
import { XVideoService } from '../media/x-video.js';
import { MtprotoChannelService } from '../research/mtproto-channels.js';
import { DashboardService } from '../dashboard/dashboard.js';

@Injectable()
export class TelegramRuntime
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly stop = new AbortController();
  private lock?: Client;
  private bot?: Bot;
  private uploadBot?: Bot;
  private loops: Promise<void>[] = [];
  private lastPoll = 0;
  private active = false;
  private botId = '';
  // grammY's fetch types still use the abort-controller polyfill; native signals
  // implement the cancellation methods used by its HTTP client.
  private get telegramSignal(): Parameters<Bot['api']['getUpdates']>[1] {
    return this.stop.signal as unknown as Parameters<
      Bot['api']['getUpdates']
    >[1];
  }
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly logger: JsonLogger,
    private readonly inbox: Inbox,
    private readonly dispatcher: Dispatcher,
    private readonly outbox: Outbox,
    private readonly retention: Retention,
    private readonly briefings: BriefingScheduler,
    @Optional() private readonly operatorAlerts?: OperatorAlertService,
    @Optional() private readonly youtubeAudio?: YoutubeAudioService,
    @Optional() private readonly mtproto?: MtprotoChannelService,
    @Optional() private readonly dashboard?: DashboardService,
    @Optional() private readonly xVideo?: XVideoService,
  ) {}

  get readiness(): { enabled: boolean; ready: boolean } {
    const enabled = !!this.config.values.TELEGRAM_BOT_TOKEN;
    return {
      enabled,
      ready: !enabled || (this.active && Date.now() - this.lastPoll < 90000),
    };
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.retention.clean();
    if (!this.config.values.TELEGRAM_BOT_TOKEN) {
      this.loops = [this.guard('retention', () => this.clean())];
      this.logger.warn('telegram_disabled');
      return;
    }
    this.bot = new Bot(this.config.values.TELEGRAM_BOT_TOKEN, {
      client: { timeoutSeconds: 40 },
    });
    this.uploadBot = new Bot(this.config.values.TELEGRAM_BOT_TOKEN, {
      client: { timeoutSeconds: 300 },
    });
    try {
      const identity = await telegramStartupRead(
        'getMe',
        () => this.bot!.api.getMe(this.telegramSignal),
        this.logger,
        this.stop.signal,
      );
      this.botId = String(identity.id);
      const webhook = await telegramStartupRead(
        'getWebhookInfo',
        () => this.bot!.api.getWebhookInfo(this.telegramSignal),
        this.logger,
        this.stop.signal,
      );
      if (webhook.url)
        throw new Error('WEBHOOK_CONFIGURED_REMOVE_BEFORE_POLLING');
      this.lock = new Client({
        connectionString: this.config.values.DATABASE_URL,
        connectionTimeoutMillis: 5000,
        keepAlive: true,
      });
      this.lock.on('error', (error: Error) => {
        this.logger.diagnostic('polling_lock_connection_lost', error);
        this.halt();
      });
      this.lock.on('end', () => this.halt());
      await this.lock.connect();
      const result = await this.lock.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS acquired',
        [`telegram-poller:${this.botId}`],
      );
      if (!result.rows[0]?.acquired)
        throw new Error('POLLING_CONSUMER_ALREADY_RUNNING');
      await this.retention.clean();
      this.active = true;
      this.lastPoll = Date.now();
      this.loops = [
        this.guard('poll', () => this.poll()),
        this.guard('process', () => this.process()),
        this.guard('deliver', () => this.deliver()),
        this.guard('retention', () => this.clean()),
        this.guard('briefings', () => this.scheduledBriefings()),
        this.guard('operator_alerts', () => this.scheduledOperatorAlerts()),
        this.guard('youtube_audio', () => this.processYoutubeAudio()),
        this.guard('x_video', () => this.processXVideo()),
        this.guard('mtproto_channels', () => this.scheduledMtprotoChannels()),
        this.guard('dashboard_hourly', () => this.scheduledDashboard()),
      ];
      this.logger.log('telegram_polling_started', { botId: this.botId });
    } catch (error) {
      this.halt();
      await this.lock?.end().catch(() => undefined);
      throw error;
    }
  }

  private halt(): void {
    this.active = false;
    this.stop.abort();
  }

  private async guard(name: string, fn: () => Promise<void>): Promise<void> {
    while (!this.stop.signal.aborted) {
      try {
        await fn();
      } catch (error) {
        if (this.stop.signal.aborted) return;
        this.logger.diagnostic(`${name}_loop_failed`, error);
        await this.pause(2000);
      }
    }
  }
  private async pause(ms: number): Promise<void> {
    await delay(ms, undefined, { signal: this.stop.signal }).catch(
      () => undefined,
    );
  }
  private async poll(): Promise<void> {
    const state = await this.db.telegramPollingState.findUnique({
      where: { botId: this.botId },
    });
    const updates = await this.bot!.api.getUpdates(
      {
        offset: state?.offset ?? 0,
        timeout: 25,
        limit: 100,
        allowed_updates: ['message', 'callback_query'],
      },
      this.telegramSignal,
    );
    // Never advance the offset if the dedicated advisory-lock connection was lost.
    if (!this.active) return;
    await this.lock!.query('SELECT 1');
    if (!this.active) return;
    await this.inbox.ingest(this.botId, updates);
    for (const update of updates) {
      if (update.callback_query) {
        await this.bot!.api.answerCallbackQuery(update.callback_query.id).catch(
          () => undefined,
        );
      }
    }
    this.lastPoll = Date.now();
  }
  private async process(): Promise<void> {
    const key = await this.inbox.claim(this.botId);
    if (key) await this.dispatcher.process(key);
    else await this.pause(250);
  }
  private async deliver(): Promise<void> {
    const delivered = await this.outbox.deliverOne(
      this.botId,
      async (chatId, text, buttons) => {
        const reply_markup = buildTelegramInlineKeyboard(buttons);
        await this.bot!.api.sendMessage(
          chatId,
          text,
          {
            link_preview_options: { is_disabled: true },
            ...(reply_markup ? { reply_markup } : {}),
          },
          this.telegramSignal,
        );
      },
    );
    await this.pause(delivered ? 1100 : 500);
  }
  private async clean(): Promise<void> {
    await this.pause(3600000);
    if (!this.stop.signal.aborted) await this.retention.clean();
  }
  private async scheduledBriefings(): Promise<void> {
    await this.briefings.runDue(this.botId, () => this.active);
    await this.pause(30000);
  }
  private async scheduledOperatorAlerts(): Promise<void> {
    if (this.operatorAlerts) {
      await this.operatorAlerts.checkAndQueue(this.botId, () => this.active);
    }
    await this.pause(900000);
  }
  private async scheduledMtprotoChannels(): Promise<void> {
    if (this.mtproto) {
      await this.mtproto.runScheduled(
        this.botId,
        () => this.active,
        this.stop.signal,
      );
    }
    await this.pause(60000);
  }
  private async scheduledDashboard(): Promise<void> {
    if (this.dashboard) {
      await this.dashboard.runScheduled(
        this.botId,
        () => this.active,
        this.stop.signal,
      );
    }
    await this.pause(60000);
  }
  private async processYoutubeAudio(): Promise<void> {
    if (!this.youtubeAudio) {
      await this.pause(60000);
      return;
    }
    const processed = await this.youtubeAudio.processNext(
      this.botId,
      async (chatId, part) => {
        await this.uploadBot!.api.sendAudio(
          chatId,
          new InputFile(part.filePath, part.fileName),
          {
            title: part.title,
            performer: part.performer,
            duration: part.durationSeconds,
            caption: part.caption,
          },
          this.telegramSignal,
        );
      },
      () => this.active,
      this.stop.signal,
    );
    await this.pause(processed ? 500 : 3000);
  }
  private async processXVideo(): Promise<void> {
    if (!this.xVideo) {
      await this.pause(60000);
      return;
    }
    const processed = await this.xVideo.processNext(
      this.botId,
      async (chatId, part) => {
        await this.uploadBot!.api.sendVideo(
          chatId,
          new InputFile(part.filePath, part.fileName),
          {
            duration: part.durationSeconds,
            ...(part.width ? { width: part.width } : {}),
            ...(part.height ? { height: part.height } : {}),
            supports_streaming: true,
            caption: part.caption,
          },
          this.telegramSignal,
        );
      },
      () => this.active,
      this.stop.signal,
    );
    await this.pause(processed ? 500 : 3000);
  }
  async onModuleDestroy(): Promise<void> {
    this.halt();
    await Promise.allSettled(this.loops);
    await this.lock?.end().catch(() => undefined);
  }
}
