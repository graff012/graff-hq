import { Injectable } from '@nestjs/common';
import {
  Api,
  Logger,
  TelegramClient,
  errors,
  helpers,
  sessions,
} from 'teleproto';
import { UserError } from '../common/errors.js';
import { AppConfig } from '../config/config.js';
import {
  CHANNEL_USERNAME_PATTERN,
  readEncryptedMtprotoSession,
} from './mtproto-auth.js';

export const MTPROTO_CHANNEL_CLIENT = Symbol('MTPROTO_CHANNEL_CLIENT');

const MAX_HISTORY_PAGE_SIZE = 50;
const MAX_BACKFILL_PAGES = 5;

export class MtprotoFloodWaitError extends Error {
  readonly waitSeconds: number;

  constructor(waitSeconds: number) {
    super('MTPROTO_FLOOD_WAIT');
    this.name = 'MtprotoFloodWaitError';
    this.waitSeconds = Math.max(1, Math.ceil(waitSeconds));
  }
}

export interface MtprotoPost {
  messageId: number;
  publishedAt: number;
  text: string;
  url: string;
}

export interface MtprotoFetchParams {
  username: string;
  minMessageId: number;
  maxPosts: number;
  timeoutMs: number;
  expectedChannelId?: string | null;
}

export interface MtprotoFetchResult {
  channelId: string;
  username: string;
  title: string;
  posts: MtprotoPost[];
  highestMessageId: number;
  truncated: boolean;
}

export interface MtprotoChannelClient {
  fetchChannelPosts(
    params: MtprotoFetchParams,
    signal?: AbortSignal,
  ): Promise<MtprotoFetchResult>;
}

function cleanText(value: string, max: number): string {
  let cleaned = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
      '',
    )
    .trim();
  if (cleaned.length > max) {
    cleaned = cleaned
      .slice(0, max)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trim();
  }
  return cleaned;
}

/**
 * Strictly verify that a resolved Telegram entity is a public broadcast channel
 * matching the expected allowlisted username and (if known) stored channelId.
 */
export function verifyResolvedPublicChannel(
  entity: unknown,
  expectedUsername: string,
  expectedChannelId?: string | null,
): { channelId: string; username: string; title: string } {
  const normalizedExpected = expectedUsername.trim().toLowerCase();
  if (!CHANNEL_USERNAME_PATTERN.test(normalizedExpected)) {
    throw new UserError(
      'MTPROTO_CHANNEL_MISMATCH',
      'Invalid expected channel username.',
    );
  }
  if (!entity || typeof entity !== 'object') {
    throw new UserError(
      'MTPROTO_CHANNEL_MISMATCH',
      'Resolved Telegram entity is not a public broadcast channel.',
    );
  }
  const rec = entity as Record<string, unknown>;
  if (typeof rec.className === 'string' && rec.className !== 'Channel') {
    throw new UserError(
      'MTPROTO_CHANNEL_MISMATCH',
      'Resolved Telegram entity is not a public broadcast channel.',
    );
  }
  if (rec.broadcast !== true || rec.megagroup === true) {
    throw new UserError(
      'MTPROTO_CHANNEL_MISMATCH',
      'Resolved Telegram chat is not a public broadcast channel.',
    );
  }
  const actualUsername =
    typeof rec.username === 'string' ? rec.username.trim().toLowerCase() : '';
  if (!actualUsername || actualUsername !== normalizedExpected) {
    throw new UserError(
      'MTPROTO_CHANNEL_MISMATCH',
      'Resolved channel username did not match the allowlist.',
    );
  }
  const channelId =
    rec.id !== undefined && rec.id !== null ? String(rec.id).trim() : '';
  if (!/^\d{1,40}$/.test(channelId)) {
    throw new UserError(
      'MTPROTO_CHANNEL_MISMATCH',
      'Resolved channel ID is invalid.',
    );
  }
  if (expectedChannelId && channelId !== expectedChannelId) {
    throw new UserError(
      'MTPROTO_CHANNEL_MISMATCH',
      'Resolved channel ID changed from the stored cursor.',
    );
  }
  const rawTitle = typeof rec.title === 'string' ? rec.title : actualUsername;
  const title = cleanText(rawTitle, 200) || actualUsername;
  return { channelId, username: actualUsername, title };
}

export function extractFloodWaitSeconds(error: unknown): number | null {
  if (error instanceof MtprotoFloodWaitError) {
    return error.waitSeconds;
  }
  if (error && typeof error === 'object') {
    const rec = error as Record<string, unknown>;
    if (
      (error instanceof errors.FloodWaitError ||
        rec.errorMessage === 'FLOOD' ||
        (error instanceof Error && error.name === 'FloodWaitError')) &&
      typeof rec.seconds === 'number' &&
      Number.isFinite(rec.seconds) &&
      rec.seconds >= 0
    ) {
      return Math.max(1, Math.ceil(rec.seconds));
    }
    const text =
      typeof rec.message === 'string'
        ? rec.message
        : typeof rec.errorMessage === 'string'
          ? rec.errorMessage
          : '';
    const match = /\bFLOOD_WAIT_(\d+)\b/.exec(text);
    if (match) {
      return Math.max(1, Number(match[1]));
    }
  }
  if (typeof error === 'string') {
    const match = /\bFLOOD_WAIT_(\d+)\b/.exec(error);
    if (match) {
      return Math.max(1, Number(match[1]));
    }
  }
  return null;
}

function createSilentTeleprotoLogger(): Logger {
  const logger = new Logger();
  logger.setLevel('none' as Logger['logLevel']);
  logger.handler = () => {};
  return logger;
}

async function withTimeoutAndAbort<T>(
  operation: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw new UserError('MTPROTO_ABORTED', 'MTProto sync was cancelled.');
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(new UserError('MTPROTO_ABORTED', 'MTProto sync was cancelled.'));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(
        new UserError('MTPROTO_TIMEOUT', 'MTProto channel request timed out.'),
      );
    }, timeoutMs);
    timer.unref();
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    operation.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

@Injectable()
export class TeleprotoChannelClient implements MtprotoChannelClient {
  constructor(private readonly config: AppConfig) {}

  async fetchChannelPosts(
    params: MtprotoFetchParams,
    signal?: AbortSignal,
  ): Promise<MtprotoFetchResult> {
    const normalizedUsername = params.username.trim().toLowerCase();
    if (!CHANNEL_USERNAME_PATTERN.test(normalizedUsername)) {
      throw new UserError(
        'MTPROTO_CHANNEL_MISMATCH',
        'Channel username is invalid.',
      );
    }
    const stored = await readEncryptedMtprotoSession(
      this.config.values.MTPROTO_SESSION_PATH,
      this.config.values.MTPROTO_SESSION_KEY,
    );
    if (stored.apiId !== this.config.values.MTPROTO_API_ID) {
      throw new UserError(
        'MTPROTO_API_ID_MISMATCH',
        'Stored MTProto session API ID does not match MTPROTO_API_ID.',
      );
    }
    const client = new TelegramClient(
      new sessions.StringSession(stored.sessionString),
      stored.apiId,
      this.config.values.MTPROTO_API_HASH,
      {
        connectionRetries: 1,
        autoReconnect: false,
        catchUp: false,
        floodSleepThreshold: 0,
        timeout: Math.max(2, Math.ceil(params.timeoutMs / 1000)),
        baseLogger: createSilentTeleprotoLogger(),
      },
    );

    const run = async (): Promise<MtprotoFetchResult> => {
      await client.connect();
      const resolved = await client.invoke(
        new Api.contacts.ResolveUsername({ username: normalizedUsername }),
      );
      const peerChannelId =
        resolved.peer instanceof Api.PeerChannel
          ? String(resolved.peer.channelId)
          : null;
      const entity = peerChannelId
        ? resolved.chats.find((chat) => String(chat.id) === peerChannelId)
        : undefined;
      const verified = verifyResolvedPublicChannel(
        entity,
        normalizedUsername,
        params.expectedChannelId,
      );
      if (!(entity instanceof Api.Channel) || entity.accessHash === undefined) {
        throw new UserError(
          'MTPROTO_CHANNEL_MISMATCH',
          'Resolved channel is missing an access hash.',
        );
      }
      const inputPeer = new Api.InputPeerChannel({
        channelId: entity.id,
        accessHash: entity.accessHash,
      });

      const maxPosts = Math.min(Math.max(1, params.maxPosts), 50);
      const minMessageId = Math.max(0, params.minMessageId);
      const candidates = new Map<number, MtprotoPost>();
      let maxSeenId = minMessageId;
      let truncated = false;

      if (minMessageId === 0) {
        const pageLimit = Math.min(maxPosts, MAX_HISTORY_PAGE_SIZE);
        const history = await client.invoke(
          new Api.messages.GetHistory({
            peer: inputPeer,
            offsetId: 0,
            offsetDate: 0,
            addOffset: 0,
            limit: pageLimit,
            maxId: 0,
            minId: 0,
            hash: helpers.returnBigInt(0),
          }),
        );
        const messages =
          'messages' in history && Array.isArray(history.messages)
            ? history.messages
            : [];
        for (const msg of messages) {
          if (!(msg instanceof Api.Message)) continue;
          if (!Number.isSafeInteger(msg.id) || msg.id <= 0) continue;
          if (msg.id > maxSeenId) maxSeenId = msg.id;
          const text = cleanText(msg.message ?? '', 2000);
          if (!text) continue;
          const publishedAt =
            typeof msg.date === 'number' &&
            Number.isSafeInteger(msg.date) &&
            msg.date > 0
              ? msg.date
              : Math.floor(Date.now() / 1000);
          candidates.set(msg.id, {
            messageId: msg.id,
            publishedAt,
            text,
            url: `https://t.me/${verified.username}/${msg.id}`,
          });
        }
      } else {
        let offsetId = 0;
        let pages = 0;
        while (pages < MAX_BACKFILL_PAGES) {
          if (signal?.aborted) {
            throw new UserError(
              'MTPROTO_ABORTED',
              'MTProto sync was cancelled.',
            );
          }
          pages += 1;
          const history = await client.invoke(
            new Api.messages.GetHistory({
              peer: inputPeer,
              offsetId,
              offsetDate: 0,
              addOffset: 0,
              limit: MAX_HISTORY_PAGE_SIZE,
              maxId: 0,
              minId: minMessageId,
              hash: helpers.returnBigInt(0),
            }),
          );
          const messages =
            'messages' in history && Array.isArray(history.messages)
              ? history.messages
              : [];
          if (messages.length === 0) break;

          let oldestInPage = Number.MAX_SAFE_INTEGER;
          for (const msg of messages) {
            if (typeof msg.id === 'number' && msg.id < oldestInPage) {
              oldestInPage = msg.id;
            }
            if (!(msg instanceof Api.Message)) continue;
            if (!Number.isSafeInteger(msg.id) || msg.id <= minMessageId) {
              continue;
            }
            if (msg.id > maxSeenId) maxSeenId = msg.id;
            const text = cleanText(msg.message ?? '', 2000);
            if (!text) continue;
            const publishedAt =
              typeof msg.date === 'number' &&
              Number.isSafeInteger(msg.date) &&
              msg.date > 0
                ? msg.date
                : Math.floor(Date.now() / 1000);
            candidates.set(msg.id, {
              messageId: msg.id,
              publishedAt,
              text,
              url: `https://t.me/${verified.username}/${msg.id}`,
            });
          }

          if (
            messages.length < MAX_HISTORY_PAGE_SIZE ||
            oldestInPage <= minMessageId + 1 ||
            oldestInPage === Number.MAX_SAFE_INTEGER
          ) {
            break;
          }
          if (pages === MAX_BACKFILL_PAGES) {
            truncated = true;
            break;
          }
          offsetId = oldestInPage;
        }
      }

      const sorted = [...candidates.values()].sort(
        (a, b) => a.messageId - b.messageId,
      );
      const hitPostCap = sorted.length > maxPosts;
      if (hitPostCap) truncated = true;
      const posts = sorted.slice(0, maxPosts);
      const highestMessageId = hitPostCap
        ? (posts[posts.length - 1]?.messageId ?? minMessageId)
        : Math.max(
            minMessageId,
            maxSeenId,
            posts[posts.length - 1]?.messageId ?? 0,
          );

      return {
        channelId: verified.channelId,
        username: verified.username,
        title: verified.title,
        posts,
        highestMessageId,
        truncated,
      };
    };

    try {
      return await withTimeoutAndAbort(run(), params.timeoutMs, signal);
    } catch (error) {
      const waitSeconds = extractFloodWaitSeconds(error);
      if (waitSeconds !== null) {
        throw new MtprotoFloodWaitError(waitSeconds);
      }
      if (error instanceof UserError) throw error;
      throw new UserError(
        'MTPROTO_FETCH_FAILED',
        'Could not read public channel history.',
      );
    } finally {
      await client.disconnect().catch(() => undefined);
    }
  }
}
