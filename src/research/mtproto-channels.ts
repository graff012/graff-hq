import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { Authorization } from '../auth/auth.js';
import { UserError, errorCode } from '../common/errors.js';
import { JsonLogger } from '../common/logger.js';
import { AppConfig } from '../config/config.js';
import { Database } from '../database/database.js';
import type {
  MtprotoChannelCursor,
  Prisma,
} from '../generated/prisma/client.js';
import { safeText, type RequestContext } from '../tasks/contracts.js';
import { validateMtprotoSessionPath } from './mtproto-auth.js';
import {
  MTPROTO_CHANNEL_CLIENT,
  MtprotoFloodWaitError,
  extractFloodWaitSeconds,
  type MtprotoChannelClient,
  type MtprotoFetchResult,
} from './mtproto-client.js';
import { ResearchService } from './research.js';

export interface MtprotoSyncOptions {
  botId?: string;
  chatId?: string;
  notify?: boolean;
  isActive?: () => boolean;
  now?: Date;
  signal?: AbortSignal;
}

export interface MtprotoSyncResult {
  saved: number;
  skippedCooldown: number;
  failed: number;
  summary: string;
}

@Injectable()
export class MtprotoChannelService {
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly research: ResearchService,
    private readonly logger: JsonLogger,
    @Inject(MTPROTO_CHANNEL_CLIENT)
    private readonly client: MtprotoChannelClient,
  ) {}

  get enabled(): boolean {
    return this.config.values.MTPROTO_ENABLED;
  }

  async ensureWorkOwner(
    txOrDb: Database | Prisma.TransactionClient,
    ownerId: string,
  ): Promise<{ id: string; telegramId: string }> {
    await this.auth.requireOwner(txOrDb, ownerId);
    const owner = await txOrDb.user.findUniqueOrThrow({
      where: { id: ownerId },
      select: { id: true, telegramId: true },
    });
    if (owner.telegramId !== this.config.workOwnerTelegramId) {
      throw new UserError(
        'WORK_OWNER_REQUIRED',
        'MTProto channel ingestion is private to the configured work owner.',
      );
    }
    return owner;
  }

  private async hasSessionFile(): Promise<boolean> {
    try {
      const resolvedPath = validateMtprotoSessionPath(
        this.config.values.MTPROTO_SESSION_PATH,
      );
      const info = await lstat(resolvedPath);
      return info.isFile() && !info.isSymbolicLink();
    } catch {
      return false;
    }
  }

  async status(tx: Prisma.TransactionClient, ownerId: string): Promise<string> {
    await this.ensureWorkOwner(tx, ownerId);
    const sessionExists = await this.hasSessionFile();
    const channels = this.config.values.MTPROTO_CHANNELS;
    const cursors = await tx.mtprotoChannelCursor.findMany({
      where: { ownerId },
      orderBy: { username: 'asc' },
    });
    const cursorMap = new Map(cursors.map((c) => [c.username, c]));
    const now = new Date();
    const lines = [
      `MTProto channels: ${this.enabled ? 'enabled' : 'disabled'}`,
      `Groups: ${this.config.values.MTPROTO_ALLOW_GROUPS ? 'enabled' : 'disabled'}`,
      `DM read: ${this.config.values.MTPROTO_DM_READ_ENABLED ? 'enabled' : 'disabled'}`,
      `DM send: ${this.config.values.MTPROTO_DM_SEND_ENABLED ? 'enabled (confirm required)' : 'disabled'}`,
      `Session file: ${sessionExists ? 'present' : 'missing (run pnpm tg:connect locally)'}`,
      `Allowlisted channels (${channels.length}): ${channels.length ? channels.map((c) => `@${c}`).join(', ') : 'none'}`,
    ];
    for (const username of channels) {
      const cursor = cursorMap.get(username);
      if (!cursor) {
        lines.push(`- @${username}: not synced yet (cursor 0)`);
        continue;
      }
      const synced = cursor.lastSyncedAt
        ? `${cursor.lastSyncedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`
        : 'never';
      const cooldown =
        cursor.nextAllowedAt && cursor.nextAllowedAt > now
          ? `; flood-wait until ${cursor.nextAllowedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`
          : '';
      const err = cursor.lastError ? `; error: ${cursor.lastError}` : '';
      lines.push(
        `- @${username}: cursor #${cursor.lastMessageId}, synced ${synced}${cooldown}${err}`,
      );
    }
    lines.push('Use /channels sync to fetch new public channel posts now.');
    return lines.join('\n');
  }

  async syncNow(
    ownerId: string,
    options?: MtprotoSyncOptions,
  ): Promise<MtprotoSyncResult> {
    await this.ensureWorkOwner(this.db, ownerId);
    if (!this.enabled) {
      throw new UserError(
        'MTPROTO_DISABLED',
        'MTProto channel ingestion is disabled. Set MTPROTO_ENABLED=true and run pnpm tg:connect to enable it.',
      );
    }
    const channels = this.config.values.MTPROTO_CHANNELS;
    if (!channels.length) {
      throw new UserError(
        'MTPROTO_NO_CHANNELS',
        'No MTProto channels are allowlisted in MTPROTO_CHANNELS.',
      );
    }
    const owner = await this.db.user.findUniqueOrThrow({
      where: { id: ownerId },
      select: { timezone: true },
    });
    const now = options?.now ?? new Date();
    const existingCursors = await this.db.mtprotoChannelCursor.findMany({
      where: { ownerId },
    });
    const cursorMap = new Map<string, MtprotoChannelCursor>(
      existingCursors.map((c) => [c.username, c]),
    );

    let saved = 0;
    let skippedCooldown = 0;
    let failed = 0;
    let syncedChannels = 0;
    let floodWaited = 0;
    const perChannelSaved: { username: string; count: number }[] = [];
    const highestCursors: string[] = [];

    for (const username of channels) {
      if (options?.isActive?.() === false || options?.signal?.aborted) {
        break;
      }
      const cursor = cursorMap.get(username);
      if (cursor?.nextAllowedAt && cursor.nextAllowedAt > now) {
        skippedCooldown += 1;
        continue;
      }

      let fetched: MtprotoFetchResult;
      try {
        fetched = await this.client.fetchChannelPosts(
          {
            username,
            minMessageId: cursor?.lastMessageId ?? 0,
            maxPosts: this.config.values.MTPROTO_MAX_POSTS_PER_CHANNEL,
            timeoutMs: this.config.values.MTPROTO_REQUEST_TIMEOUT_MS,
            expectedChannelId: cursor?.channelId ?? null,
            allowGroups: this.config.values.MTPROTO_ALLOW_GROUPS,
          },
          options?.signal,
        );
        const fetchedUsername = fetched.username.trim().toLowerCase();
        if (fetchedUsername !== username) {
          throw new UserError(
            'MTPROTO_CHANNEL_MISMATCH',
            'Fetched channel username did not match the allowlist.',
          );
        }
        if (cursor?.channelId && fetched.channelId !== cursor.channelId) {
          throw new UserError(
            'MTPROTO_CHANNEL_MISMATCH',
            'Fetched channel ID changed unexpectedly.',
          );
        }

        const currentMin = cursor?.lastMessageId ?? 0;
        const orderedPosts = [...fetched.posts]
          .filter(
            (post) =>
              Number.isSafeInteger(post.messageId) &&
              post.messageId > currentMin &&
              post.url === `https://t.me/${username}/${post.messageId}`,
          )
          .sort((a, b) => a.messageId - b.messageId);

        const result = await this.db.$transaction(async (tx) => {
          await this.ensureWorkOwner(tx, ownerId);
          let channelSaved = 0;
          for (const post of orderedPosts) {
            const excerpt = post.text.trim().slice(0, 2000);
            if (!excerpt || !safeText(excerpt)) continue;
            const requestId = `mtproto:${ownerId}:${username}:${post.messageId}`;
            const ctx: RequestContext = {
              ownerId,
              requestId,
              sourceKey: `${requestId}:createTask`,
              receivedAt: now,
              timezone: owner.timezone,
            };
            const created = await this.research.addForwarded(tx, ctx, {
              url: post.url,
              excerpt,
              publishedAt: post.publishedAt,
            });
            if (created.created) channelSaved += 1;
          }
          const nextLastMessageId = Math.max(
            currentMin,
            fetched.highestMessageId,
          );
          const updatedCursor = await tx.mtprotoChannelCursor.upsert({
            where: { ownerId_username: { ownerId, username } },
            create: {
              ownerId,
              username,
              channelId: fetched.channelId,
              title: fetched.title.slice(0, 200) || null,
              lastMessageId: nextLastMessageId,
              lastSyncedAt: now,
              nextAllowedAt: null,
              lastError: null,
            },
            update: {
              channelId: fetched.channelId,
              title: fetched.title.slice(0, 200) || null,
              lastMessageId: nextLastMessageId,
              lastSyncedAt: now,
              nextAllowedAt: null,
              lastError: null,
            },
          });
          return { channelSaved, updatedCursor };
        });

        saved += result.channelSaved;
        syncedChannels += 1;
        highestCursors.push(
          `${username}:${result.updatedCursor.lastMessageId}`,
        );
        if (result.channelSaved > 0) {
          perChannelSaved.push({ username, count: result.channelSaved });
        }
      } catch (error) {
        if (options?.signal?.aborted) break;
        const waitSeconds = extractFloodWaitSeconds(error);
        if (error instanceof MtprotoFloodWaitError || waitSeconds !== null) {
          const seconds =
            error instanceof MtprotoFloodWaitError
              ? error.waitSeconds
              : (waitSeconds ?? 60);
          const clamped = Math.min(Math.max(seconds, 1), 86400);
          const nextAllowedAt = new Date(now.getTime() + clamped * 1000);
          await this.db.$transaction(async (tx) => {
            await this.ensureWorkOwner(tx, ownerId);
            await tx.mtprotoChannelCursor.upsert({
              where: { ownerId_username: { ownerId, username } },
              create: {
                ownerId,
                username,
                lastMessageId: 0,
                nextAllowedAt,
                lastSyncedAt: now,
                lastError: 'FLOOD_WAIT',
              },
              update: {
                nextAllowedAt,
                lastSyncedAt: now,
                lastError: 'FLOOD_WAIT',
              },
            });
          });
          floodWaited += 1;
          continue;
        }
        this.logger.diagnostic('mtproto_channel_sync_failed', error, username);
        const safeCode = errorCode(error).slice(0, 120);
        await this.db.$transaction(async (tx) => {
          await this.ensureWorkOwner(tx, ownerId);
          await tx.mtprotoChannelCursor.upsert({
            where: { ownerId_username: { ownerId, username } },
            create: {
              ownerId,
              username,
              lastMessageId: 0,
              lastSyncedAt: now,
              lastError: safeCode,
            },
            update: {
              lastSyncedAt: now,
              lastError: safeCode,
            },
          });
        });
        failed += 1;
      }
    }

    if (options?.notify && saved > 0 && options.botId && options.chatId) {
      const highestCursorHash = createHash('sha256')
        .update(highestCursors.sort().join(','))
        .digest('hex')
        .slice(0, 16);
      const operationKey = `mtproto:notify:${ownerId}:${highestCursorHash}`;
      const notifyText = [
        `MTProto channel sync: ${saved} new post(s) saved.`,
        ...perChannelSaved.map(
          (item) => `- @${item.username}: ${item.count} new`,
        ),
        'Use /research or /news to browse.',
      ].join('\n');
      await this.db.$transaction(async (tx) => {
        await this.ensureWorkOwner(tx, ownerId);
        const existing = await tx.outboundMessage.findUnique({
          where: { operationKey },
          select: { id: true },
        });
        if (!existing) {
          await tx.outboundMessage.create({
            data: {
              operationKey,
              botId: options.botId!,
              ownerId,
              chatId: options.chatId!,
              text: notifyText,
            },
          });
        }
      });
    }

    const parts = [
      `Synced ${syncedChannels}/${channels.length} channel(s): ${saved} new post(s) saved`,
    ];
    if (skippedCooldown > 0) parts.push(`${skippedCooldown} in cooldown`);
    if (floodWaited > 0) parts.push(`${floodWaited} rate-limited`);
    if (failed > 0) parts.push(`${failed} failed`);
    const summaryLines = [parts.join('; ') + '.'];
    for (const item of perChannelSaved) {
      summaryLines.push(`- @${item.username}: ${item.count} new`);
    }
    if (saved > 0) {
      summaryLines.push('Use /research or /news to browse saved posts.');
    }
    return {
      saved,
      skippedCooldown,
      failed,
      summary: summaryLines.join('\n'),
    };
  }

  async runScheduled(
    botId: string,
    isActive: () => boolean,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!this.enabled || !isActive() || signal?.aborted) return;
    const telegramId = this.config.workOwnerTelegramId;
    if (!telegramId || !this.auth.permits(telegramId)) return;
    const owner = await this.db.user.findUnique({
      where: { telegramId },
      select: { id: true, telegramId: true, active: true },
    });
    if (!owner || !owner.active || !this.auth.permits(owner.telegramId)) {
      return;
    }
    const channels = this.config.values.MTPROTO_CHANNELS;
    if (!channels.length) return;
    const cursors = await this.db.mtprotoChannelCursor.findMany({
      where: { ownerId: owner.id },
    });
    const cursorMap = new Map(cursors.map((c) => [c.username, c]));
    const now = new Date();
    const intervalMs = this.config.values.MTPROTO_SYNC_INTERVAL_MS;
    const anyDue = channels.some((username) => {
      const cursor = cursorMap.get(username);
      if (cursor?.nextAllowedAt && cursor.nextAllowedAt > now) return false;
      if (!cursor?.lastSyncedAt) return true;
      return now.getTime() - cursor.lastSyncedAt.getTime() >= intervalMs;
    });
    if (!anyDue) return;

    await this.syncNow(owner.id, {
      botId,
      chatId: owner.telegramId,
      notify: true,
      isActive,
      now,
      signal,
    });
  }
}
