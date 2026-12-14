import { Injectable } from '@nestjs/common';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Prisma, User } from '../generated/prisma/client.js';
import { AppConfig } from '../config/config.js';
import { Database } from '../database/database.js';
import { Authorization } from '../auth/auth.js';
import { AiBudget } from '../llm/budget.js';
import { JsonLogger } from '../common/logger.js';
import { UserError } from '../common/errors.js';

const GOOGLE_TOKEN_WARN_AGE_MS = 132 * 60 * 60 * 1000; // 5.5 days
const FAILED_REMINDER_LOOKBACK_MS = 7 * 86400000;

@Injectable()
export class OperatorAlertService {
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly budget: AiBudget,
    private readonly logger: JsonLogger,
  ) {}

  private async requireWorkOwner(
    db: Database | Prisma.TransactionClient,
    ownerId: string,
  ): Promise<User> {
    await this.auth.requireOwner(db, ownerId);
    const owner = await db.user.findUnique({ where: { id: ownerId } });
    if (!owner || owner.telegramId !== this.config.workOwnerTelegramId) {
      throw new UserError(
        'WORK_OWNER_REQUIRED',
        'Budget and operator status are private to the configured work owner.',
      );
    }
    return owner;
  }

  async budgetReport(ownerId: string, now = new Date()): Promise<string> {
    await this.requireWorkOwner(this.db, ownerId);
    const s = await this.budget.summary(now.toISOString().slice(0, 7));
    const lines = [
      `AI Budget (${s.period} UTC): $${s.spentUsd.toFixed(4)} / $${s.limitUsd.toFixed(2)} (${s.percentUsed}%)`,
      `Remaining: $${s.remainingUsd.toFixed(4)} · Active provider: ${s.activeProvider} · Requests: ${s.requests}`,
    ];
    if (s.byProvider.length) {
      lines.push(
        `Provider breakdown: ${s.byProvider.map((p) => `${p.provider} $${p.amountUsd.toFixed(4)} (${p.requests})`).join(', ')}`,
      );
    }
    if (s.uncertainCount > 0) {
      lines.push(
        `${s.uncertainCount} uncertain reservation(s) retained conservatively.`,
      );
    }
    if (s.limitUsd > 0 && s.spentUsd >= s.limitUsd) {
      lines.push(
        'Status: Monthly budget limit reached; AI actions are paused while deterministic commands remain active.',
      );
    } else if (s.limitUsd > 0 && s.spentUsd >= s.limitUsd * 0.8) {
      lines.push('Status: Warning — above 80% of monthly budget.');
    }
    return lines.join('\n');
  }

  async checkAndQueue(
    botId: string,
    isActive: () => boolean,
    now = new Date(),
  ): Promise<number> {
    if (!this.config.values.OPERATOR_ALERTS_ENABLED || !isActive()) return 0;
    const telegramId = this.config.workOwnerTelegramId;
    if (!telegramId) return 0;
    const owner = await this.db.user.findUnique({ where: { telegramId } });
    if (!owner?.active || !this.auth.permits(owner.telegramId)) return 0;

    const candidates: { operationKey: string; text: string }[] = [];

    // a) AI Budget 80% / 100% warnings
    const period = now.toISOString().slice(0, 7);
    const s = await this.budget.summary(period);
    if (s.limitUsd > 0 && s.spentUsd >= s.limitUsd) {
      candidates.push({
        operationKey: `op-alert:${botId}:budget-100:${period}`,
        text: `Operator alert: AI monthly budget (${period} UTC) reached $${s.spentUsd.toFixed(2)} / $${s.limitUsd.toFixed(2)}. AI actions are paused; commands still work. Check /budget.`,
      });
    } else if (s.limitUsd > 0 && s.spentUsd >= s.limitUsd * 0.8) {
      candidates.push({
        operationKey: `op-alert:${botId}:budget-80:${period}`,
        text: `Operator alert: AI monthly budget (${period} UTC) passed 80% ($${s.spentUsd.toFixed(2)} / $${s.limitUsd.toFixed(2)}). Check /budget.`,
      });
    }

    // b) Google OAuth 7-day testing token expiry warning
    if (
      this.config.values.GOOGLE_CLIENT_ID &&
      this.config.values.GOOGLE_CLIENT_SECRET &&
      this.config.values.GOOGLE_TOKEN_KEY
    ) {
      try {
        const info = await stat(
          resolve(this.config.values.GOOGLE_CREDENTIALS_PATH),
        );
        const ageMs = now.getTime() - info.mtimeMs;
        if (ageMs >= GOOGLE_TOKEN_WARN_AGE_MS) {
          const days = (ageMs / (24 * 60 * 60 * 1000)).toFixed(1);
          candidates.push({
            operationKey: `op-alert:${botId}:google-token-expiry:${Math.floor(info.mtimeMs)}`,
            text: `Operator alert: Google OAuth credentials are ${days} days old. Testing-mode refresh tokens expire after ~7 days; run pnpm google:connect to avoid Gmail/Calendar/HH alert interruption.`,
          });
        }
      } catch {
        // Ignore missing or unreadable credential files.
      }
    }

    // c) Terminal failed reminders (last 7 days)
    const failedReminders = await this.db.reminder.findMany({
      where: {
        ownerId: owner.id,
        status: 'FAILED',
        updatedAt: {
          gte: new Date(now.getTime() - FAILED_REMINDER_LOOKBACK_MS),
        },
      },
      orderBy: { number: 'asc' },
      take: 5,
      select: { id: true, number: true },
    });
    for (const reminder of failedReminders) {
      candidates.push({
        operationKey: `op-alert:${botId}:reminder-failed:${reminder.id}`,
        text: `Operator alert: Reminder #${reminder.number} permanently failed delivery. Run /reminders all to review.`,
      });
    }

    if (!candidates.length || !isActive()) return 0;

    const queued = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'op-alert:' + owner.id}))`;
      const verifiedOwner = await this.requireWorkOwner(tx, owner.id);
      if (!isActive()) return 0;
      let count = 0;
      for (const candidate of candidates) {
        const existing = await tx.outboundMessage.findUnique({
          where: { operationKey: candidate.operationKey },
          select: { id: true },
        });
        if (!existing) {
          await tx.outboundMessage.create({
            data: {
              operationKey: candidate.operationKey,
              botId,
              ownerId: verifiedOwner.id,
              chatId: verifiedOwner.telegramId,
              text: candidate.text,
            },
          });
          count++;
        }
      }
      return count;
    });

    if (queued > 0) {
      this.logger.log('operator_alerts_queued', { count: queued });
    }
    return queued;
  }
}
