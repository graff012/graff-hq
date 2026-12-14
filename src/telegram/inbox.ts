import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Update } from 'grammy/types';
import { Database } from '../database/database.js';
import { Authorization } from '../auth/auth.js';
import { AppConfig } from '../config/config.js';
import { UserError } from '../common/errors.js';
import { VOICE_PREFIX, VOICE_REJECTED, voiceMetadata } from './voice-format.js';
import {
  encodeForwardedChannel,
  FORWARDED_RESEARCH_PREFIX,
} from '../research/forwarded.js';
import {
  encodeForwardedHh,
  HH_FORWARDED_PREFIX,
} from '../career/hh-forwarded.js';
import { callbackDataToCommand } from './buttons.js';

@Injectable()
export class Inbox {
  constructor(
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly config: AppConfig,
  ) {}

  async ingest(botId: string, updates: Update[]): Promise<void> {
    if (!updates.length) return;
    await this.db.$transaction(async (tx) => {
      for (const update of updates) {
        const message = update.message;
        const cq = !message ? update.callback_query : undefined;
        let fromId: string;
        let chatId: string;
        let text: string;
        let receivedAt: Date;
        if (message) {
          if (
            !message.from ||
            !this.auth.permits(String(message.from.id), message.chat.type)
          )
            continue;
          // Only a public channel text forward becomes research data. Other
          // forwards remain unsupported and no forwarded text reaches the model.
          text = message.forward_origin
            ? (encodeForwardedChannel(message.forward_origin, message.text) ??
              encodeForwardedHh(
                message.forward_origin,
                message.text,
                message.entities,
              ) ??
              '/unsupported')
            : message.voice
              ? voiceMetadata(
                  message.voice.file_id,
                  message.voice.duration,
                  message.voice.file_size,
                )
              : message.text?.trimStart().startsWith(VOICE_PREFIX) ||
                  message.text
                    ?.trimStart()
                    .startsWith(FORWARDED_RESEARCH_PREFIX) ||
                  message.text?.trimStart().startsWith(HH_FORWARDED_PREFIX) ||
                  message.text?.trim() === VOICE_REJECTED
                ? '/unsupported'
                : (message.text ?? '/unsupported');
          fromId = String(message.from.id);
          chatId = String(message.chat.id);
          receivedAt = new Date(message.date * 1000);
        } else if (cq) {
          if (
            !cq.from ||
            cq.message?.chat?.type !== 'private' ||
            String(cq.message.chat.id) !== String(cq.from.id) ||
            !this.auth.permits(String(cq.from.id), 'private')
          )
            continue;
          fromId = String(cq.from.id);
          chatId = String(cq.message.chat.id);
          text = callbackDataToCommand(cq.data ?? '') ?? '/unsupported';
          receivedAt = new Date();
        } else {
          continue;
        }
        const owner = await tx.user.upsert({
          where: { telegramId: fromId },
          create: {
            telegramId: fromId,
            timezone: this.config.values.TZ,
          },
          update: {},
        });
        if (!owner.active) continue;
        const key = `${botId}:${update.update_id}`;
        const count = await tx.telegramUpdate.count({
          where: {
            ownerId: owner.id,
            createdAt: { gt: new Date(Date.now() - 60000) },
          },
        });
        await tx.telegramUpdate.upsert({
          where: { key },
          update: {},
          create: {
            key,
            botId,
            updateId: update.update_id,
            ownerId: owner.id,
            chatId,
            text: count >= 20 ? '/rate-limited' : text.slice(0, 4097),
            receivedAt,
          },
        });
      }
      const offset = Math.max(...updates.map((u) => u.update_id)) + 1;
      await tx.$executeRaw`INSERT INTO "TelegramPollingState" ("botId", "offset") VALUES (${botId}, ${offset})
        ON CONFLICT ("botId") DO UPDATE SET "offset" = GREATEST("TelegramPollingState"."offset", EXCLUDED."offset")`;
    });
  }

  async claim(botId: string): Promise<string | null> {
    const leaseToken = randomUUID();
    const claimed = await this.db.$queryRaw<{ key: string }[]>`
      UPDATE "TelegramUpdate" SET "status" = 'PROCESSING', "leaseToken" = ${leaseToken},
        "leaseUntil" = NOW() + INTERVAL '180 seconds', "attempts" = "attempts" + 1
      WHERE "key" = (
        SELECT q."key" FROM "TelegramUpdate" q
        WHERE q."botId" = ${botId} AND q."nextAttemptAt" <= NOW()
          AND (q."status" = 'PENDING' OR (q."status" = 'PROCESSING' AND q."leaseUntil" < NOW()))
          AND NOT EXISTS (SELECT 1 FROM "TelegramUpdate" busy
            WHERE busy."ownerId" = q."ownerId" AND busy."botId" = q."botId" AND busy."key" <> q."key"
              AND busy."status" = 'PROCESSING' AND busy."leaseUntil" > NOW())
        ORDER BY q."createdAt", q."updateId" FOR UPDATE SKIP LOCKED LIMIT 1
      ) RETURNING "key"`;
    return claimed[0]?.key ?? null;
  }

  async fail(key: string, leaseToken: string, code: string): Promise<void> {
    const update = await this.db.telegramUpdate.findUnique({ where: { key } });
    if (!update) return;
    await this.db.telegramUpdate.updateMany({
      where: { key, leaseToken, status: 'PROCESSING' },
      data: {
        status: update.attempts >= 5 ? 'FAILED' : 'PENDING',
        leaseUntil: null,
        leaseToken: null,
        errorCode: code,
        nextAttemptAt: new Date(
          Date.now() + Math.min(60000, 1000 * 2 ** update.attempts),
        ),
      },
    });
  }

  /** Renew only a live lease still held by this processor; never revive an expired lease. */
  async renew(key: string, leaseToken: string): Promise<boolean> {
    const now = new Date();
    const updated = await this.db.telegramUpdate.updateMany({
      where: { key, leaseToken, status: 'PROCESSING', leaseUntil: { gt: now } },
      data: { leaseUntil: new Date(now.getTime() + 180000) },
    });
    return updated.count === 1;
  }

  async assertLease(
    tx: import('../generated/prisma/client.js').Prisma.TransactionClient,
    key: string,
    token: string,
  ): Promise<void> {
    const rows = await tx.$queryRaw<
      { key: string }[]
    >`SELECT "key" FROM "TelegramUpdate" WHERE "key" = ${key} AND "leaseToken" = ${token} AND "status" = 'PROCESSING' AND "leaseUntil" > NOW() FOR UPDATE`;
    if (!rows.length)
      throw new UserError('STALE_LEASE', 'Request is being recovered.');
  }
}
