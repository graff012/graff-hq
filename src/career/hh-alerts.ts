import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Authorization } from '../auth/auth.js';
import { UserError } from '../common/errors.js';
import { AppConfig } from '../config/config.js';
import { Database } from '../database/database.js';
import type { Prisma } from '../generated/prisma/client.js';
import { JsonLogger } from '../common/logger.js';
import { GoogleWorkSource } from '../work/google.js';
import { parseHhAlertEmail, parseHhVacancyText } from './hh-alert-parse.js';
import { forwardedHhText, type HhForwarded } from './hh-forwarded.js';
import { hhDigestButtons } from '../telegram/buttons.js';

const MAX_DIGEST_ITEMS = 8;

function cleanTitle(value: string): string {
  return [...value]
    .filter((character) => {
      const code = character.codePointAt(0)!;
      return code >= 32 && code !== 127;
    })
    .join('')
    .slice(0, 180);
}

@Injectable()
export class HhAlertService {
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly google: GoogleWorkSource,
    private readonly logger: JsonLogger,
  ) {}

  private async requireWorkOwner(
    db: Database | Prisma.TransactionClient,
    ownerId: string,
  ): Promise<{ id: string; telegramId: string }> {
    await this.auth.requireOwner(db, ownerId);
    const owner = await db.user.findUniqueOrThrow({
      where: { id: ownerId },
      select: { id: true, telegramId: true },
    });
    if (owner.telegramId !== this.config.workOwnerTelegramId)
      throw new UserError(
        'WORK_OWNER_REQUIRED',
        'HH email alerts are private to the configured work owner.',
      );
    return owner;
  }

  /** Called inside the same transaction as the owner's forwarded Telegram message. */
  async addForwarded(
    tx: Prisma.TransactionClient,
    ownerId: string,
    value: HhForwarded,
  ): Promise<string> {
    await this.auth.requireOwner(tx, ownerId);
    const vacancies = parseHhVacancyText(forwardedHhText(value));
    if (!vacancies.length)
      return 'No HH vacancy links found in that forwarded message.';
    const gmailId = `tg:${value.forwardedAt}`.slice(0, 128);
    const result = await tx.hhAlertVacancy.createMany({
      data: vacancies.map((vacancy) => ({
        ownerId,
        vacancyId: vacancy.vacancyId,
        title: vacancy.title,
        url: vacancy.url,
        gmailId,
        notifiedAt: new Date(),
      })),
      skipDuplicates: true,
    });
    return `Forwarded HH message: ${vacancies.length} vacancy link(s), ${result.count} new. Use /hhfind <text> to filter.`;
  }

  async status(ownerId: string): Promise<string> {
    await this.requireWorkOwner(this.db, ownerId);
    if (!this.config.values.HH_ALERTS_ENABLED)
      return 'HH email alerts are disabled. Set HH_ALERTS_ENABLED=true.';
    if (!this.config.hhAlertsConfigured)
      return 'HH email alerts need Google credentials and GOOGLE_TOKEN_KEY.';
    if (!(await this.google.configured('gmailRead')))
      return 'Gmail read access is not authorized. Run pnpm google:connect and grant mailbox read access.';
    const recent = await this.db.hhAlertVacancy.findFirst({
      where: { ownerId },
      orderBy: { foundAt: 'desc' },
      select: { foundAt: true },
    });
    return `HH email alerts are enabled. Query: ${this.config.values.HH_ALERT_QUERY}. Last vacancy found: ${
      recent
        ? recent.foundAt.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
        : 'none yet'
    }.`;
  }

  async list(ownerId: string): Promise<string> {
    await this.auth.requireOwner(this.db, ownerId);
    const rows = await this.db.hhAlertVacancy.findMany({
      where: { ownerId },
      orderBy: { foundAt: 'desc' },
      take: 10,
    });
    return this.render(rows);
  }

  async find(ownerId: string, query: string): Promise<string> {
    await this.auth.requireOwner(this.db, ownerId);
    const text = query.trim().slice(0, 100);
    if (!text) return this.list(ownerId);
    const numeric = /^[1-9]\d{0,19}$/.test(text);
    const rows = await this.db.hhAlertVacancy.findMany({
      where: {
        ownerId,
        ...(numeric
          ? { vacancyId: text }
          : { title: { contains: text, mode: 'insensitive' } }),
      },
      orderBy: { foundAt: 'desc' },
      take: 10,
    });
    return this.render(
      rows,
      `No stored HH vacancies match “${text}”. This searches only vacancies HH has already emailed; it cannot query HH live.`,
    );
  }

  private render(
    rows: {
      title: string;
      url: string;
      foundAt: Date;
    }[],
    empty = 'No HH alert vacancies stored yet. Set up HH Autosearch with email notifications, then run /hhalerts scan.',
  ): string {
    if (!rows.length) return empty;
    return rows
      .map(
        (row, index) =>
          `${index + 1}. ${cleanTitle(row.title)} — ${row.url} — ${row.foundAt.toISOString().slice(0, 10)}`,
      )
      .join('\n');
  }

  async scan(requesterOwnerId?: string): Promise<string> {
    if (requesterOwnerId)
      await this.requireWorkOwner(this.db, requesterOwnerId);
    if (
      !this.config.values.HH_ALERTS_ENABLED ||
      !this.config.hhAlertsConfigured
    )
      return 'HH email alerts are not configured.';
    if (!(await this.google.configured('gmailRead')))
      return 'Gmail read access is missing. Run pnpm google:connect and grant mailbox read access.';
    const telegramId = this.config.workOwnerTelegramId;
    if (!telegramId)
      return 'Set WORK_OWNER_TELEGRAM_ID so HH alerts have one owner.';
    const owner = await this.db.user.findUnique({
      where: { telegramId },
      select: { id: true, telegramId: true, active: true },
    });
    if (!owner || !owner.active || !this.auth.permits(owner.telegramId))
      return 'The configured HH alert owner is unavailable.';

    let messages: Record<string, unknown>[];
    try {
      messages = await this.google.gmailMessages(
        this.config.values.HH_ALERT_QUERY,
        this.config.values.HH_ALERT_MAX_RESULTS,
      );
    } catch (error) {
      this.logger.diagnostic('hh_alert_scan_failed', error);
      return 'HH alert emails could not be read. Check Google access and try again.';
    }

    const parsedList = messages.flatMap((message) => {
      const parsed = parseHhAlertEmail(message);
      return parsed ? [parsed] : [];
    });

    const botId = this.config.values.TELEGRAM_BOT_TOKEN.split(':')[0];

    try {
      return await this.db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'hh-alert:' + owner.id}))`;
        await this.requireWorkOwner(tx, owner.id);

        let parsedMessages = 0;
        for (const parsed of parsedList) {
          const already = await tx.hhAlertMessage.findUnique({
            where: {
              ownerId_gmailId: { ownerId: owner.id, gmailId: parsed.gmailId },
            },
            select: { id: true },
          });
          if (already) continue;
          if (parsed.vacancies.length)
            await tx.hhAlertVacancy.createMany({
              data: parsed.vacancies.map((vacancy) => ({
                ownerId: owner.id,
                vacancyId: vacancy.vacancyId,
                title: vacancy.title,
                url: vacancy.url,
                gmailId: parsed.gmailId,
              })),
              skipDuplicates: true,
            });
          await tx.hhAlertMessage.createMany({
            data: [
              {
                ownerId: owner.id,
                gmailId: parsed.gmailId,
                found: parsed.vacancies.length,
              },
            ],
            skipDuplicates: true,
          });
          parsedMessages += 1;
        }

        const pending = await tx.hhAlertVacancy.findMany({
          where: { ownerId: owner.id, notifiedAt: null },
          orderBy: { foundAt: 'asc' },
          take: MAX_DIGEST_ITEMS,
        });
        if (!pending.length)
          return `Checked ${messages.length} HH email(s); no new vacancies.`;

        if (!botId || !/^\d{1,20}$/.test(botId))
          return 'Telegram is not configured, so HH alerts cannot be delivered.';

        const key = createHash('sha256')
          .update(pending.map((row) => row.vacancyId).join(','))
          .digest('hex')
          .slice(0, 16);
        const operationKey = `hh-alert:${owner.id}:${key}`;
        const text = [
          `New HH vacancies (${pending.length})`,
          ...pending.map(
            (row, index) =>
              `${index + 1}. ${cleanTitle(row.title)}\n${row.url}`,
          ),
          'Track one: /jobsave <link>',
          'Draft a cover letter: /draft <role> | <company> | <requirements> | <experience>',
        ].join('\n');

        const existingOutbound = await tx.outboundMessage.findUnique({
          where: { operationKey },
          select: { id: true },
        });
        if (!existingOutbound) {
          await tx.outboundMessage.create({
            data: {
              operationKey,
              botId,
              ownerId: owner.id,
              chatId: owner.telegramId,
              text,
              buttons: hhDigestButtons(
                pending,
              ) as unknown as Prisma.InputJsonValue,
            },
          });
        }
        await tx.hhAlertVacancy.updateMany({
          where: { id: { in: pending.map((row) => row.id) } },
          data: { notifiedAt: new Date() },
        });
        if (existingOutbound)
          return `HH digest already queued for ${pending.length} vacancy(ies).`;
        return `Queued ${pending.length} new HH vacancy notification(s) from ${parsedMessages} newly parsed email(s).`;
      });
    } catch (error) {
      if (error instanceof UserError) throw error;
      this.logger.diagnostic('hh_alert_delivery_failed', error);
      return 'HH vacancies could not be saved or queued. Please try again.';
    }
  }
}
