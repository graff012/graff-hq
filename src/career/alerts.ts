import { Injectable } from '@nestjs/common';
import { Authorization } from '../auth/auth.js';
import { UserError } from '../common/errors.js';
import { JsonLogger } from '../common/logger.js';
import { Database } from '../database/database.js';
import { object } from '../work/http.js';
import type { Prisma } from '../generated/prisma/client.js';
import { CareerHttp, formatResult, parseCareerSearch } from './career.js';

const DAY = 24 * 60 * 60 * 1000;
const RETENTION = 7 * DAY;

async function lockAlert(
  tx: Prisma.TransactionClient,
  ownerId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'career-alert:' + ownerId}))`;
}

@Injectable()
export class CareerAlertService {
  constructor(private readonly auth: Authorization) {}

  /** Called inside the same transaction as the owner's Telegram request. */
  async execute(
    tx: Prisma.TransactionClient,
    ownerId: string,
    botId: string,
    chatId: string,
    args: string,
  ): Promise<string> {
    await this.auth.requireOwner(tx, ownerId);
    const owner = await tx.user.findUniqueOrThrow({ where: { id: ownerId } });
    if (!botId || chatId !== owner.telegramId)
      throw new UserError('FORBIDDEN', 'Alerts require your private chat.');
    const input = args.trim();
    if (!input) {
      const alert = await tx.careerAlert.findUnique({ where: { ownerId } });
      return alert?.enabled
        ? `Job alerts are on for: ${alert.query}. ${alert.initialized ? 'First page checked daily.' : 'The first check establishes a baseline without sending old results.'}${alert.lastError ? ` Last check: ${alert.lastError}.` : ''}\nTurn off: /career alerts off`
        : 'Job alerts are off. Turn them on with /career alerts on <role or skills>.';
    }
    const on = /^on\s+([\s\S]+)$/i.exec(input);
    if (input.toLowerCase() !== 'off' && !on)
      throw new UserError(
        'CAREER_ALERT_INPUT',
        'Use /career alerts on <role or skills> or /career alerts off.',
      );
    let query = '';
    if (on) {
      if (/(?:^|\s)--(?:area|page)(?:\s|$)/i.test(on[1]!))
        throw new UserError(
          'CAREER_ALERT_INPUT',
          'Set the location with /career area; alert searches do not take area or page options.',
        );
      query = parseCareerSearch(on[1]!).query;
    }
    await lockAlert(tx, ownerId);
    // A queued alert is cancelled immediately. A send already underway may arrive.
    await tx.careerAlertNotice.updateMany({
      where: { ownerId, status: 'PENDING' },
      data: { status: 'FAILED', text: null },
    });
    await tx.outboundMessage.updateMany({
      where: { careerAlertNotice: { is: { ownerId } }, status: 'PENDING' },
      data: {
        status: 'FAILED',
        text: null,
        errorCode: 'CAREER_ALERT_CANCELLED',
        leaseToken: null,
        leaseUntil: null,
      },
    });
    const previous = await tx.careerAlert.findUnique({ where: { ownerId } });
    if (!on) {
      if (previous)
        await tx.careerAlert.update({
          where: { ownerId },
          data: { enabled: false, version: { increment: 1 }, lastError: null },
        });
      return 'Job alerts are off. A message already being sent may still arrive.';
    }
    await tx.careerAlert.upsert({
      where: { ownerId },
      create: {
        ownerId,
        botId,
        query,
        enabled: true,
        initialized: false,
        nextScanAt: new Date(),
      },
      update: {
        botId,
        query,
        enabled: true,
        initialized: false,
        nextScanAt: new Date(),
        version: { increment: 1 },
        lastError: null,
      },
    });
    return `Job alerts are on for: ${query}. The first check establishes a baseline; later checks look for new results once a day. Turn off: /career alerts off`;
  }

  /** Delivery checks happen before sending. A concurrent opt-out after this check may still race a send. */
  async permitsDelivery(
    db: Database,
    noticeId: string,
    ownerId: string,
    botId: string,
  ): Promise<boolean> {
    const notice = await db.careerAlertNotice.findUnique({
      where: { id: noticeId },
    });
    if (
      !notice ||
      notice.ownerId !== ownerId ||
      notice.botId !== botId ||
      notice.status !== 'PENDING' ||
      !notice.text
    )
      return false;
    const setting = await db.careerAlert.findUnique({ where: { ownerId } });
    return (
      !!setting?.enabled &&
      setting.botId === botId &&
      setting.version === notice.version
    );
  }
}

@Injectable()
export class CareerAlertScheduler {
  constructor(
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly http: CareerHttp,
    private readonly logger: JsonLogger,
  ) {}

  private async reconcile(botId: string, now: Date): Promise<void> {
    const cutoff = new Date(now.getTime() - RETENTION);
    await this.db.careerAlertNotice.updateMany({
      where: { createdAt: { lt: cutoff }, text: { not: null } },
      data: { text: null },
    });
    await this.db.careerAlertNotice.updateMany({
      where: { createdAt: { lt: cutoff }, status: 'PENDING' },
      data: { status: 'FAILED' },
    });
    const pending = await this.db.careerAlertNotice.findMany({
      where: { botId, status: 'PENDING', outbound: { is: null } },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    for (const notice of pending) {
      await this.db.$transaction(async (tx) => {
        await lockAlert(tx, notice.ownerId);
        const current = await tx.careerAlertNotice.findUnique({
          where: { id: notice.id },
        });
        const setting = await tx.careerAlert.findUnique({
          where: { ownerId: notice.ownerId },
        });
        if (!current || current.status !== 'PENDING' || !current.text) return;
        const owner = await tx.user.findUnique({
          where: { id: notice.ownerId },
        });
        if (
          !owner?.active ||
          !this.auth.permits(owner.telegramId) ||
          !setting?.enabled ||
          setting.version !== notice.version ||
          setting.botId !== botId
        ) {
          await tx.careerAlertNotice.update({
            where: { id: notice.id },
            data: { status: 'FAILED', text: null },
          });
          return;
        }
        await tx.outboundMessage.upsert({
          where: { careerAlertNoticeId: notice.id },
          create: {
            operationKey: `career-alert:${notice.id}`,
            botId,
            ownerId: notice.ownerId,
            chatId: owner.telegramId,
            text: current.text,
            careerAlertNoticeId: notice.id,
          },
          update: {},
        });
      });
    }
  }

  async runDue(
    botId: string,
    isActive: () => boolean,
    now = new Date(),
  ): Promise<void> {
    if (!isActive()) return;
    await this.reconcile(botId, now);
    const due = await this.db.careerAlert.findMany({
      where: { botId, enabled: true, nextScanAt: { lte: now } },
      orderBy: { nextScanAt: 'asc' },
      take: 10,
    });
    for (const alert of due) {
      if (!isActive()) return;
      try {
        await this.scan(alert.ownerId, alert.version, botId, isActive, now);
      } catch (error) {
        this.logger.diagnostic('career_alert_scan_failed', error);
        const code =
          error instanceof UserError ? error.code : 'CAREER_UNAVAILABLE';
        await this.db.careerAlert.updateMany({
          where: {
            ownerId: alert.ownerId,
            enabled: true,
            version: alert.version,
          },
          data: {
            lastError: code,
            nextScanAt: new Date(now.getTime() + 60 * 60 * 1000),
          },
        });
      }
    }
  }

  private async scan(
    ownerId: string,
    version: number,
    botId: string,
    isActive: () => boolean,
    now: Date,
  ): Promise<void> {
    const owner = await this.db.user.findUnique({ where: { id: ownerId } });
    if (!owner?.active || !this.auth.permits(owner.telegramId)) {
      await this.db.careerAlert.updateMany({
        where: { ownerId, botId, version, enabled: true },
        data: { nextScanAt: new Date(now.getTime() + DAY) },
      });
      return;
    }
    const setting = await this.db.careerAlert.findUnique({
      where: { ownerId },
    });
    if (
      !setting?.enabled ||
      setting.version !== version ||
      setting.botId !== botId
    )
      return;
    const pref = await this.db.careerPreference.findUnique({
      where: { ownerId },
      select: { areaId: true },
    });
    const selectedArea = pref?.areaId === 'all' ? null : (pref?.areaId ?? '97');
    const response = object(
      await this.http.search({
        query: setting.query,
        area: selectedArea,
        page: 1,
        orderBy: 'publication_time',
      }),
    );
    if (
      !Array.isArray(response.items) ||
      !Number.isSafeInteger(response.found) ||
      Number(response.found) < 0
    )
      throw new UserError(
        'CAREER_RESPONSE',
        'HeadHunter returned an unexpected response.',
      );
    const raw = response.items.slice(0, 10);
    const candidates = raw.flatMap((item: unknown) => {
      const row = object(item);
      const id =
        typeof row.id === 'string' && /^[1-9]\d{0,19}$/.test(row.id)
          ? row.id
          : null;
      const rendered = id && formatResult(row, owner.timezone);
      return id && rendered ? [{ id, rendered }] : [];
    });
    if (raw.length && !candidates.length)
      throw new UserError(
        'CAREER_RESPONSE',
        'HeadHunter returned no usable vacancy links.',
      );
    if (!isActive()) return;
    await this.db.$transaction(async (tx) => {
      await lockAlert(tx, ownerId);
      await this.auth.requireOwner(tx, ownerId);
      if (!isActive()) return;
      const current = await tx.careerAlert.findUnique({ where: { ownerId } });
      const latestPref = await tx.careerPreference.findUnique({
        where: { ownerId },
        select: { areaId: true },
      });
      if (
        !current?.enabled ||
        current.version !== version ||
        current.botId !== botId ||
        (latestPref?.areaId ?? null) !== (pref?.areaId ?? null)
      )
        return;
      for (const candidate of candidates) {
        const exists = await tx.careerAlertNotice.findUnique({
          where: { ownerId_vacancyId: { ownerId, vacancyId: candidate.id } },
        });
        if (exists) continue;
        const text = `Job alert — newly seen result\n${candidate.rendered}\n\nOnly the latest search page is checked. Stop alerts: /career alerts off`;
        const notice = await tx.careerAlertNotice.create({
          data: {
            ownerId,
            botId,
            version,
            vacancyId: candidate.id,
            text: current.initialized ? text : null,
            status: current.initialized ? 'PENDING' : 'SUCCEEDED',
            createdAt: now,
          },
        });
        if (current.initialized)
          await tx.outboundMessage.create({
            data: {
              operationKey: `career-alert:${notice.id}`,
              botId,
              ownerId,
              chatId: owner.telegramId,
              text,
              careerAlertNoticeId: notice.id,
            },
          });
      }
      await tx.careerAlert.update({
        where: { ownerId },
        data: {
          initialized: true,
          nextScanAt: new Date(now.getTime() + DAY),
          lastError: null,
        },
      });
    });
  }
}
