import {
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { AppConfig } from '../config/config.js';
import { JsonLogger } from '../common/logger.js';
import { GoogleWorkSource } from '../work/google.js';
import { HhAlertService } from './hh-alerts.js';

@Injectable()
export class HhAlertScheduler
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly config: AppConfig,
    private readonly google: GoogleWorkSource,
    private readonly alerts: HhAlertService,
    private readonly logger: JsonLogger,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (
      !this.config.values.HH_ALERTS_ENABLED ||
      !this.config.hhAlertsConfigured ||
      !this.config.values.TELEGRAM_BOT_TOKEN
    )
      return;
    if (!(await this.google.configured('gmailRead'))) return;
    this.timer = setInterval(
      () => void this.run(),
      this.config.values.HH_ALERT_INTERVAL_MS,
    );
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.alerts.scan();
    } catch (error) {
      this.logger.diagnostic('hh_alert_scan_failed', error);
    } finally {
      this.running = false;
    }
  }
}
