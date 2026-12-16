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
  allowGroups?: boolean;
}

export interface MtprotoFetchResult {
  channelId: string;
  username: string;
  title: string;
  posts: MtprotoPost[];
  highestMessageId: number;
  truncated: boolean;
}

export interface MtprotoDialogSummary {
  peerId: string;
  kind: 'dm' | 'group';
  title: string;
  username: string | null;
  unreadCount: number;
  lastMessageAt: number | null;
  lastPreview: string;
}

export interface MtprotoDirectMessage {
  messageId: number;
  publishedAt: number;
  outgoing: boolean;
  senderName: string;
  text: string;
}

export interface MtprotoReadMessagesResult {
  peerId: string;
  kind: 'dm' | 'group';
  title: string;
  username: string | null;
  messages: MtprotoDirectMessage[];
}

export interface MtprotoSendResult {
  peerId: string;
  title: string;
  username: string | null;
  messageId: number;
}

export interface MtprotoChannelClient {
  fetchChannelPosts(
    params: MtprotoFetchParams,
    signal?: AbortSignal,
  ): Promise<MtprotoFetchResult>;
  listUnreadDialogs(
    params: { limit: number; timeoutMs: number },
    signal?: AbortSignal,
  ): Promise<MtprotoDialogSummary[]>;
  readConversation(
    params: { target: string; limit: number; timeoutMs: number },
    signal?: AbortSignal,
  ): Promise<MtprotoReadMessagesResult>;
  sendDirectMessage(
    params: { target: string; text: string; timeoutMs: number },
    signal?: AbortSignal,
  ): Promise<MtprotoSendResult>;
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
 * (or public megagroup when allowGroups is true) matching the expected
 * allowlisted username and (if known) stored channelId.
 */
export function verifyResolvedPublicChannel(
  entity: unknown,
  expectedUsername: string,
  expectedChannelId?: string | null,
  allowGroups = false,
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
  const isAllowedChatType = allowGroups
    ? rec.broadcast === true || rec.megagroup === true
    : rec.broadcast === true && rec.megagroup !== true;
  if (!isAllowedChatType) {
    throw new UserError(
      'MTPROTO_CHANNEL_MISMATCH',
      allowGroups
        ? 'Resolved Telegram chat is not a public channel or megagroup.'
        : 'Resolved Telegram chat is not a public broadcast channel.',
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

interface ResolvedDialogEntry {
  peerId: string;
  kind: 'dm' | 'group';
  title: string;
  username: string | null;
  unreadCount: number;
  lastMessageAt: number | null;
  lastPreview: string;
  inputPeer: Api.TypeInputPeer;
  isPrivateHumanUser: boolean;
}

function peerKey(peer: Api.TypePeer | undefined): string | null {
  if (peer instanceof Api.PeerUser) return `user:${String(peer.userId)}`;
  if (peer instanceof Api.PeerChat) return `chat:${String(peer.chatId)}`;
  if (peer instanceof Api.PeerChannel) {
    return `channel:${String(peer.channelId)}`;
  }
  return null;
}

function formatUserName(user: Api.User): string {
  const joined = [user.firstName, user.lastName]
    .filter((part): part is string => typeof part === 'string' && !!part.trim())
    .join(' ');
  const cleaned = cleanText(joined, 120);
  if (cleaned) return cleaned;
  const username =
    typeof user.username === 'string' ? user.username.trim().toLowerCase() : '';
  return username ? `@${username}` : `User ${String(user.id)}`;
}

function extractSentMessageId(result: unknown): number {
  if (result instanceof Api.UpdateShortSentMessage) {
    return Number.isSafeInteger(result.id) && result.id > 0 ? result.id : 0;
  }
  if (result instanceof Api.Updates || result instanceof Api.UpdatesCombined) {
    for (const update of result.updates) {
      if (
        update instanceof Api.UpdateMessageID &&
        Number.isSafeInteger(update.id) &&
        update.id > 0
      ) {
        return update.id;
      }
      if (
        update instanceof Api.UpdateNewMessage &&
        update.message instanceof Api.Message &&
        Number.isSafeInteger(update.message.id) &&
        update.message.id > 0
      ) {
        return update.message.id;
      }
    }
  }
  return 0;
}

@Injectable()
export class TeleprotoChannelClient implements MtprotoChannelClient {
  constructor(private readonly config: AppConfig) {}

  private async runWithClient<T>(
    timeoutMs: number,
    signal: AbortSignal | undefined,
    fallbackErrorCode: string,
    fallbackErrorMessage: string,
    operation: (client: TelegramClient) => Promise<T>,
  ): Promise<T> {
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
        timeout: Math.max(2, Math.ceil(timeoutMs / 1000)),
        baseLogger: createSilentTeleprotoLogger(),
      },
    );

    try {
      return await withTimeoutAndAbort(
        (async () => {
          await client.connect();
          return operation(client);
        })(),
        timeoutMs,
        signal,
      );
    } catch (error) {
      const waitSeconds = extractFloodWaitSeconds(error);
      if (waitSeconds !== null) {
        throw new MtprotoFloodWaitError(waitSeconds);
      }
      if (error instanceof UserError) throw error;
      throw new UserError(fallbackErrorCode, fallbackErrorMessage);
    } finally {
      await client.disconnect().catch(() => undefined);
    }
  }

  private async loadRecentDialogs(
    client: TelegramClient,
    limit: number,
  ): Promise<{
    entries: ResolvedDialogEntry[];
    usersById: Map<string, Api.User>;
    chatsById: Map<string, Api.Chat | Api.Channel>;
  }> {
    const res = await client.invoke(
      new Api.messages.GetDialogs({
        offsetDate: 0,
        offsetId: 0,
        offsetPeer: new Api.InputPeerEmpty(),
        limit: Math.min(Math.max(limit, 1), 60),
        hash: helpers.returnBigInt(0),
      }),
    );
    const usersById = new Map<string, Api.User>();
    const chatsById = new Map<string, Api.Chat | Api.Channel>();
    const topMessagesByKey = new Map<string, Api.Message>();

    if (!('dialogs' in res) || !Array.isArray(res.dialogs)) {
      return { entries: [], usersById, chatsById };
    }
    for (const user of res.users) {
      if (user instanceof Api.User) {
        usersById.set(String(user.id), user);
      }
    }
    for (const chat of res.chats) {
      if (chat instanceof Api.Chat || chat instanceof Api.Channel) {
        chatsById.set(String(chat.id), chat);
      }
    }
    for (const msg of res.messages) {
      if (!(msg instanceof Api.Message)) continue;
      const pk = peerKey(msg.peerId);
      if (pk) {
        topMessagesByKey.set(`${pk}:${msg.id}`, msg);
      }
      topMessagesByKey.set(`id:${msg.id}`, msg);
    }

    const allowGroups = this.config.values.MTPROTO_ALLOW_GROUPS;
    const entries: ResolvedDialogEntry[] = [];
    for (const dialog of res.dialogs) {
      if (!(dialog instanceof Api.Dialog)) continue;
      const pk = peerKey(dialog.peer);
      if (!pk) continue;
      const topMsg =
        topMessagesByKey.get(`${pk}:${dialog.topMessage}`) ??
        topMessagesByKey.get(`id:${dialog.topMessage}`);
      const lastMessageAt =
        topMsg && Number.isSafeInteger(topMsg.date) && topMsg.date > 0
          ? topMsg.date
          : null;
      const lastPreview = topMsg ? cleanText(topMsg.message ?? '', 140) : '';
      const unreadCount =
        typeof dialog.unreadCount === 'number' && dialog.unreadCount > 0
          ? dialog.unreadCount
          : 0;

      if (dialog.peer instanceof Api.PeerUser) {
        const user = usersById.get(String(dialog.peer.userId));
        if (!user || user.self === true || user.accessHash === undefined) {
          continue;
        }
        const username =
          typeof user.username === 'string' && user.username.trim()
            ? user.username.trim().toLowerCase()
            : null;
        entries.push({
          peerId: String(user.id),
          kind: 'dm',
          title: formatUserName(user),
          username,
          unreadCount,
          lastMessageAt,
          lastPreview,
          inputPeer: new Api.InputPeerUser({
            userId: user.id,
            accessHash: user.accessHash,
          }),
          isPrivateHumanUser: user.bot !== true && user.deleted !== true,
        });
        continue;
      }

      if (!allowGroups) continue;

      if (dialog.peer instanceof Api.PeerChat) {
        const chat = chatsById.get(String(dialog.peer.chatId));
        if (!chat || !(chat instanceof Api.Chat) || chat.deactivated) {
          continue;
        }
        entries.push({
          peerId: String(chat.id),
          kind: 'group',
          title: cleanText(chat.title, 120) || `Group ${String(chat.id)}`,
          username: null,
          unreadCount,
          lastMessageAt,
          lastPreview,
          inputPeer: new Api.InputPeerChat({ chatId: chat.id }),
          isPrivateHumanUser: false,
        });
        continue;
      }

      if (dialog.peer instanceof Api.PeerChannel) {
        const channel = chatsById.get(String(dialog.peer.channelId));
        if (
          !channel ||
          !(channel instanceof Api.Channel) ||
          channel.megagroup !== true ||
          channel.accessHash === undefined
        ) {
          continue;
        }
        const username =
          typeof channel.username === 'string' && channel.username.trim()
            ? channel.username.trim().toLowerCase()
            : null;
        entries.push({
          peerId: String(channel.id),
          kind: 'group',
          title: cleanText(channel.title, 120) || `Group ${String(channel.id)}`,
          username,
          unreadCount,
          lastMessageAt,
          lastPreview,
          inputPeer: new Api.InputPeerChannel({
            channelId: channel.id,
            accessHash: channel.accessHash,
          }),
          isPrivateHumanUser: false,
        });
      }
    }
    return { entries, usersById, chatsById };
  }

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

    return this.runWithClient(
      params.timeoutMs,
      signal,
      'MTPROTO_FETCH_FAILED',
      'Could not read public channel history.',
      async (client) => {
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
          params.allowGroups ?? false,
        );
        if (
          !(entity instanceof Api.Channel) ||
          entity.accessHash === undefined
        ) {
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
      },
    );
  }

  async listUnreadDialogs(
    params: { limit: number; timeoutMs: number },
    signal?: AbortSignal,
  ): Promise<MtprotoDialogSummary[]> {
    const maxItems = Math.min(Math.max(params.limit, 1), 20);
    const dialogLimit = Math.min(Math.max(maxItems * 3, 20), 60);
    return this.runWithClient(
      params.timeoutMs,
      signal,
      'MTPROTO_READ_FAILED',
      'Could not read Telegram dialogs.',
      async (client) => {
        const { entries } = await this.loadRecentDialogs(client, dialogLimit);
        return entries
          .filter((entry) => entry.unreadCount > 0)
          .slice(0, maxItems)
          .map((entry) => ({
            peerId: entry.peerId,
            kind: entry.kind,
            title: entry.title,
            username: entry.username,
            unreadCount: entry.unreadCount,
            lastMessageAt: entry.lastMessageAt,
            lastPreview: entry.lastPreview,
          }));
      },
    );
  }

  async readConversation(
    params: { target: string; limit: number; timeoutMs: number },
    signal?: AbortSignal,
  ): Promise<MtprotoReadMessagesResult> {
    const normalizedTarget = params.target
      .trim()
      .replace(/^@/, '')
      .toLowerCase();
    const limit = Math.min(Math.max(params.limit, 1), 20);

    return this.runWithClient(
      params.timeoutMs,
      signal,
      'MTPROTO_READ_FAILED',
      'Could not read Telegram conversation history.',
      async (client) => {
        const { entries, usersById, chatsById } = await this.loadRecentDialogs(
          client,
          60,
        );
        const matched = entries.find(
          (entry) =>
            entry.username === normalizedTarget ||
            entry.peerId === normalizedTarget,
        );
        if (!matched) {
          throw new UserError(
            'MTPROTO_PEER_NOT_FOUND',
            'Conversation was not found in your recent Telegram chats.',
          );
        }

        const history = await client.invoke(
          new Api.messages.GetHistory({
            peer: matched.inputPeer,
            offsetId: 0,
            offsetDate: 0,
            addOffset: 0,
            limit,
            maxId: 0,
            minId: 0,
            hash: helpers.returnBigInt(0),
          }),
        );

        const historyUsers = new Map(usersById);
        if ('users' in history && Array.isArray(history.users)) {
          for (const user of history.users) {
            if (user instanceof Api.User) {
              historyUsers.set(String(user.id), user);
            }
          }
        }
        const historyChats = new Map(chatsById);
        if ('chats' in history && Array.isArray(history.chats)) {
          for (const chat of history.chats) {
            if (chat instanceof Api.Chat || chat instanceof Api.Channel) {
              historyChats.set(String(chat.id), chat);
            }
          }
        }

        const rawMessages =
          'messages' in history && Array.isArray(history.messages)
            ? history.messages
            : [];
        const messages: MtprotoDirectMessage[] = [];
        for (const msg of rawMessages) {
          if (!(msg instanceof Api.Message)) continue;
          if (!Number.isSafeInteger(msg.id) || msg.id <= 0) continue;
          const text =
            cleanText(msg.message ?? '', 500) || (msg.media ? '[media]' : '');
          if (!text) continue;
          const outgoing = msg.out === true;
          let senderName = outgoing ? 'You' : matched.title;
          if (!outgoing && msg.fromId instanceof Api.PeerUser) {
            const sender = historyUsers.get(String(msg.fromId.userId));
            senderName = sender ? formatUserName(sender) : matched.title;
          } else if (!outgoing && msg.fromId instanceof Api.PeerChannel) {
            const sender = historyChats.get(String(msg.fromId.channelId));
            senderName = sender
              ? cleanText(sender.title, 80) || matched.title
              : matched.title;
          } else if (!outgoing && msg.fromId instanceof Api.PeerChat) {
            const sender = historyChats.get(String(msg.fromId.chatId));
            senderName = sender
              ? cleanText(sender.title, 80) || matched.title
              : matched.title;
          }
          const publishedAt =
            typeof msg.date === 'number' &&
            Number.isSafeInteger(msg.date) &&
            msg.date > 0
              ? msg.date
              : Math.floor(Date.now() / 1000);
          messages.push({
            messageId: msg.id,
            publishedAt,
            outgoing,
            senderName,
            text,
          });
        }
        messages.sort((a, b) => a.messageId - b.messageId);

        return {
          peerId: matched.peerId,
          kind: matched.kind,
          title: matched.title,
          username: matched.username,
          messages,
        };
      },
    );
  }

  async sendDirectMessage(
    params: { target: string; text: string; timeoutMs: number },
    signal?: AbortSignal,
  ): Promise<MtprotoSendResult> {
    const normalizedTarget = params.target
      .trim()
      .replace(/^@/, '')
      .toLowerCase();
    return this.runWithClient(
      params.timeoutMs,
      signal,
      'MTPROTO_SEND_FAILED',
      'Could not send Telegram message.',
      async (client) => {
        const { entries } = await this.loadRecentDialogs(client, 60);
        const matched = entries.find(
          (entry) =>
            entry.kind === 'dm' &&
            entry.isPrivateHumanUser &&
            (entry.username === normalizedTarget ||
              entry.peerId === normalizedTarget),
        );
        if (!matched) {
          throw new UserError(
            'MTPROTO_RECIPIENT_NOT_FOUND',
            'Recipient was not found in your recent private Telegram chats. Cold-messaging unknown users is blocked for account safety.',
          );
        }
        const sent = await client.invoke(
          new Api.messages.SendMessage({
            peer: matched.inputPeer,
            message: params.text,
            randomId: helpers.generateRandomBigInt(),
          }),
        );
        return {
          peerId: matched.peerId,
          title: matched.title,
          username: matched.username,
          messageId: extractSentMessageId(sent),
        };
      },
    );
  }
}
