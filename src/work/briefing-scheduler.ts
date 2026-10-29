import { Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import { AppConfig } from '../config/config.js';
import { Authorization } from '../auth/auth.js';
import { Database } from '../database/database.js';
import { splitTelegramText } from '../telegram/text.js';
import { WorkService } from './work.js';

type Slot = 'morning' | 'evening';

/** Only today's latest due slot is eligible, for at most two hours. */
export function dueBriefing(
  now: Date,
  timezone: string,
  mode: 'off' | 'morning' | 'both',
): { slot: Slot; date: string } | null {
  if (mode === 'off') return null;
  const local = DateTime.fromJSDate(now, { zone: timezone });
  if (!local.isValid) return null;
  const slots: { slot: Slot; hour: number }[] =
    mode === 'both'
      ? [
          { slot: 'morning', hour: 8 },
          { slot: 'evening', hour: 19 },
        ]
      : [{ slot: 'morning', hour: 8 }];
  for (const { slot, hour } of slots.reverse()) {
    const scheduled = local.startOf('day').set({ hour });
    // A nonexistent DST local time must not silently shift to a different hour.
    if (scheduled.hour !== hour) continue;
    const lateMs = local.toMillis() - scheduled.toMillis();
    if (lateMs >= 0 && lateMs < 2 * 60 * 60 * 1000)
      return { slot, date: local.toISODate()! };
  }
  return null;
}

@Injectable()
export class BriefingScheduler {
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly work: WorkService,
  ) {}

  async runDue(
    botId: string,
    isActive: () => boolean,
    now = new Date(),
  ): Promise<void> {
    const mode = this.config.values.SCHEDULED_BRIEFINGS;
    const telegramId = this.config.workOwnerTelegramId;
    if (mode === 'off' || !telegramId || !isActive()) return;
    const owner = await this.db.user.findUnique({ where: { telegramId } });
    if (!owner?.active || !this.auth.permits(telegramId)) return;
    const due = dueBriefing(now, owner.timezone, mode);
    if (!due) return;
    const requestId = `scheduled:${botId}:${owner.id}:${due.date}:${due.slot}`;
    if (await this.db.executionRecord.findUnique({ where: { requestId } }))
      return;
    const reply = await this.work.prepare(
      {
        ownerId: owner.id,
        requestId,
        sourceKey: requestId,
        receivedAt: now,
        timezone: owner.timezone,
      },
      {
        mode: 'briefing',
        source: 'all',
        question:
          due.slot === 'morning'
            ? 'Give me a morning briefing and suggest what to focus on today.'
            : 'Give me an evening briefing and suggest what to review or prepare for tomorrow.',
      },
    );
    if (!isActive()) return;
    const research = await this.db.researchItem.findMany({
      where: { ownerId: owner.id },
      orderBy: [{ createdAt: 'desc' }, { number: 'desc' }],
      take: 3,
      select: { number: true, sourceDomain: true, sourceUrl: true },
    });
    const label = due.slot === 'morning' ? 'Morning' : 'Evening';
    const sources = research.length
      ? `\n\nRecent saved research (pages not fetched):\n${research.map((item) => `#${item.number} ${item.sourceDomain}\n${item.sourceUrl}`).join('\n')}`
      : '';
    const chunks = splitTelegramText(
      `${label} briefing — ${due.date}\n\n${reply.text}${sources}`,
    );
    await this.db.$transaction(async (tx) => {
      await this.auth.requireOwner(tx, owner.id);
      if (!isActive()) return;
      // The unique request ID makes this commit idempotent across process restarts.
      await tx.executionRecord.create({
        data: {
          requestId,
          operation:
            due.slot === 'morning'
              ? 'scheduledMorningBriefing'
              : 'scheduledEveningBriefing',
          outcome: 'success',
        },
      });
      await tx.outboundMessage.createMany({
        data: chunks.map((text, index) => ({
          operationKey: `${requestId}:reply:${index}`,
          botId,
          ownerId: owner.id,
          chatId: telegramId,
          text,
        })),
      });
    });
  }
}
