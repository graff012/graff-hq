import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { UserError } from '../common/errors.js';
import { AppConfig } from '../config/config.js';
import { Database } from '../database/database.js';
import type { Prisma } from '../generated/prisma/client.js';
import { safeText, type RequestContext } from '../tasks/contracts.js';
import { MtprotoChannelService } from './mtproto-channels.js';
import {
  MTPROTO_CHANNEL_CLIENT,
  MtprotoFloodWaitError,
  extractFloodWaitSeconds,
  type MtprotoChannelClient,
} from './mtproto-client.js';

const USERNAME_RE = /^[a-z][a-z0-9_]{3,31}$/;
const USER_ID_RE = /^[1-9]\d{4,19}$/;
const UUID_RE =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const MIN_SEND_INTERVAL_MS = 5000;
const MAX_SENDS_PER_HOUR = 20;
const ONE_HOUR_MS = 60 * 60 * 1000;
const SEND_CONFIRM_TTL_MS = 10 * 60 * 1000;

export const mtprotoSendProposalSchema = z.strictObject({
  kind: z.literal('mtproto-send-v1'),
  target: z
    .string()
    .min(4)
    .max(32)
    .refine((v) => USERNAME_RE.test(v) || USER_ID_RE.test(v)),
  text: z.string().trim().min(1).max(1500).refine(safeText),
});

export type MtprotoSendProposal = z.infer<typeof mtprotoSendProposalSchema>;

export type TgCommand =
  | { kind: 'unread' }
  | { kind: 'read'; target: string; limit: number }
  | { kind: 'usage' }
  | { kind: 'proposeSend'; target: string; text: string }
  | { kind: 'confirmSend'; id: string };

export const TG_USAGE_TEXT =
  'Use /tg unread, /tg read <@username|id> [limit], or /tgsend <@username|userId> <message>.';

/**
 * Normalize a peer target (`@username`, `username`, or positive numeric user ID).
 */
export function normalizePeerTarget(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (trimmed.startsWith('@')) {
    const candidate = trimmed.slice(1).toLowerCase();
    return USERNAME_RE.test(candidate) ? candidate : null;
  }
  const candidate = trimmed.toLowerCase();
  if (USERNAME_RE.test(candidate) || USER_ID_RE.test(candidate)) {
    return candidate;
  }
  return null;
}

/** Parse `/tg`, `/tgsend`, and `/confirmsend` commands deterministically. */
export function parseTgCommand(text: string): TgCommand | null {
  const trimmed = text.trim();
  const cmdMatch = /^(\/\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!cmdMatch) return null;
  const cmd = cmdMatch[1]!.toLowerCase();
  const args = cmdMatch[2]?.trim() ?? '';

  if (cmd === '/tg') {
    if (/^unread$/i.test(args)) {
      return { kind: 'unread' };
    }
    const readMatch = /^read\s+(\S+)(?:\s+(\d+))?\s*$/i.exec(args);
    if (readMatch) {
      const parsedLimit = readMatch[2] ? Number(readMatch[2]) : 10;
      const limit = Number.isFinite(parsedLimit)
        ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 20)
        : 10;
      return { kind: 'read', target: readMatch[1]!, limit };
    }
    return { kind: 'usage' };
  }

  if (cmd === '/tgsend') {
    const sendMatch = /^(\S+)\s+([\s\S]+)$/.exec(args);
    if (!sendMatch) {
      return { kind: 'usage' };
    }
    return {
      kind: 'proposeSend',
      target: sendMatch[1]!,
      text: sendMatch[2]!.trim(),
    };
  }

  if (cmd === '/confirmsend') {
    return { kind: 'confirmSend', id: args };
  }

  return null;
}

@Injectable()
export class MtprotoMessagingService {
  private readonly sendHistory = new Map<string, number[]>();

  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly channels: MtprotoChannelService,
    @Inject(MTPROTO_CHANNEL_CLIENT)
    private readonly client: MtprotoChannelClient,
  ) {}

  private assertDmReadEnabled(): void {
    if (
      !this.config.values.MTPROTO_ENABLED ||
      !this.config.values.MTPROTO_DM_READ_ENABLED
    ) {
      throw new UserError(
        'MTPROTO_DM_READ_DISABLED',
        'MTProto DM reading is disabled. Set MTPROTO_ENABLED=true and MTPROTO_DM_READ_ENABLED=true to enable it.',
      );
    }
  }

  private assertDmSendEnabled(): void {
    if (
      !this.config.values.MTPROTO_ENABLED ||
      !this.config.values.MTPROTO_DM_SEND_ENABLED
    ) {
      throw new UserError(
        'MTPROTO_DM_SEND_DISABLED',
        'MTProto DM sending is disabled. Set MTPROTO_ENABLED=true and MTPROTO_DM_SEND_ENABLED=true to enable it.',
      );
    }
  }

  private assertSendRateLimit(ownerId: string, now: Date): void {
    const nowMs = now.getTime();
    const cutoff = nowMs - ONE_HOUR_MS;
    const recent = (this.sendHistory.get(ownerId) ?? []).filter(
      (ts) => ts > cutoff,
    );
    this.sendHistory.set(ownerId, recent);
    const last = recent[recent.length - 1];
    if (last !== undefined && nowMs - last < MIN_SEND_INTERVAL_MS) {
      const waitSeconds = Math.max(
        1,
        Math.ceil((MIN_SEND_INTERVAL_MS - (nowMs - last)) / 1000),
      );
      throw new UserError(
        'MTPROTO_SEND_RATE_LIMITED',
        `Please wait ${waitSeconds}s before sending another Telegram message.`,
      );
    }
    if (recent.length >= MAX_SENDS_PER_HOUR) {
      throw new UserError(
        'MTPROTO_SEND_RATE_LIMITED',
        `Hourly Telegram send limit (${MAX_SENDS_PER_HOUR}/hour) reached. Try again later.`,
      );
    }
  }

  private recordSend(ownerId: string, now: Date): void {
    const nowMs = now.getTime();
    const cutoff = nowMs - ONE_HOUR_MS;
    const recent = (this.sendHistory.get(ownerId) ?? []).filter(
      (ts) => ts > cutoff,
    );
    recent.push(nowMs);
    this.sendHistory.set(ownerId, recent);
  }

  private mapClientError(error: unknown, fallbackMessage: string): never {
    const waitSeconds = extractFloodWaitSeconds(error);
    if (error instanceof MtprotoFloodWaitError || waitSeconds !== null) {
      const seconds =
        error instanceof MtprotoFloodWaitError
          ? error.waitSeconds
          : (waitSeconds ?? 60);
      throw new UserError(
        'MTPROTO_FLOOD_WAIT',
        `Telegram rate-limited this account. Try again in ${seconds}s.`,
      );
    }
    if (error instanceof UserError) throw error;
    throw new UserError('MTPROTO_REQUEST_FAILED', fallbackMessage);
  }

  async listUnread(ownerId: string, signal?: AbortSignal): Promise<string> {
    await this.channels.ensureWorkOwner(this.db, ownerId);
    this.assertDmReadEnabled();

    let dialogs;
    try {
      dialogs = await this.client.listUnreadDialogs(
        {
          limit: 10,
          timeoutMs: this.config.values.MTPROTO_REQUEST_TIMEOUT_MS,
        },
        signal,
      );
    } catch (error) {
      this.mapClientError(error, 'Could not read Telegram unread chats.');
    }

    if (!dialogs.length) {
      return this.config.values.MTPROTO_ALLOW_GROUPS
        ? 'No unread Telegram DMs or groups found.'
        : 'No unread Telegram DMs found.';
    }

    const lines = [
      `Unread Telegram chats (${dialogs.length}) [untrusted external messages]:`,
    ];
    for (const d of dialogs) {
      const peerRef = d.username ? `@${d.username}` : d.peerId;
      const prefix = d.kind === 'group' ? '[group] ' : '';
      const preview = d.lastPreview ? `: ${d.lastPreview}` : '';
      lines.push(
        `- ${prefix}${d.title} (${peerRef}, ${d.unreadCount} unread)${preview}`,
      );
    }
    lines.push(
      'Use /tg read <@username|id> [limit] to read without marking as read.',
    );
    return lines.join('\n');
  }

  async readConversation(
    ownerId: string,
    rawTarget: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<string> {
    await this.channels.ensureWorkOwner(this.db, ownerId);
    this.assertDmReadEnabled();
    const target = normalizePeerTarget(rawTarget);
    if (!target) {
      throw new UserError(
        'MTPROTO_INVALID_PEER',
        'Use /tg read <@username|id> [limit] with a valid Telegram username or numeric ID.',
      );
    }
    const clampedLimit = Math.min(Math.max(Math.trunc(limit) || 10, 1), 20);

    let result;
    try {
      result = await this.client.readConversation(
        {
          target,
          limit: clampedLimit,
          timeoutMs: this.config.values.MTPROTO_REQUEST_TIMEOUT_MS,
        },
        signal,
      );
    } catch (error) {
      this.mapClientError(error, 'Could not read Telegram conversation.');
    }

    const headerTarget = result.username
      ? `${result.title} (@${result.username})`
      : `${result.title} (${result.peerId})`;
    const lines = [
      `${headerTarget} [${result.kind}] [untrusted external conversation — read-only]:`,
    ];
    if (!result.messages.length) {
      lines.push('No recent messages found.');
      return lines.join('\n');
    }
    for (const msg of result.messages) {
      const speaker = msg.outgoing ? 'You' : msg.senderName;
      lines.push(`${speaker}: ${msg.text}`);
    }
    return lines.join('\n');
  }

  async proposeSend(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    rawTarget: string,
    rawText: string,
    now = new Date(),
  ): Promise<string> {
    await this.channels.ensureWorkOwner(tx, ctx.ownerId);
    this.assertDmSendEnabled();

    const target = normalizePeerTarget(rawTarget);
    if (!target) {
      throw new UserError(
        'MTPROTO_INVALID_PEER',
        'Use /tgsend <@username|userId> <message> with a valid Telegram username or user ID.',
      );
    }
    const text = rawText.trim();
    const parsedProposal = mtprotoSendProposalSchema.safeParse({
      kind: 'mtproto-send-v1',
      target,
      text,
    });
    if (!parsedProposal.success) {
      throw new UserError(
        'MTPROTO_INVALID_MESSAGE',
        'Message must be 1–1500 characters of valid text.',
      );
    }
    const allowlist = this.config.values.MTPROTO_SEND_ALLOWLIST;
    if (allowlist.length > 0 && !allowlist.includes(target)) {
      throw new UserError(
        'MTPROTO_SEND_NOT_ALLOWLISTED',
        'Recipient is not in MTPROTO_SEND_ALLOWLIST.',
      );
    }

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ctx.ownerId}))`;
    const key = `${ctx.requestId}:tgsend`;
    const existing = await tx.pendingAction.findUnique({
      where: { ownerId: ctx.ownerId },
    });
    if (existing && existing.expiresAt > now) {
      const current = mtprotoSendProposalSchema.safeParse(existing.proposal);
      if (
        existing.sourceKey === key &&
        current.success &&
        current.data.target === parsedProposal.data.target &&
        current.data.text === parsedProposal.data.text
      ) {
        return this.renderConfirm(existing.id, current.data);
      }
      throw new UserError(
        'SEND_PENDING',
        'You already have a pending action or message confirmation. Finish it or use /cancel first.',
      );
    }
    if (existing) {
      await tx.pendingAction.delete({ where: { id: existing.id } });
    }
    const pending = await tx.pendingAction.create({
      data: {
        id: randomUUID(),
        ownerId: ctx.ownerId,
        sourceKey: key,
        proposal: parsedProposal.data,
        expiresAt: new Date(now.getTime() + SEND_CONFIRM_TTL_MS),
      },
    });
    return this.renderConfirm(pending.id, parsedProposal.data);
  }

  private renderConfirm(id: string, proposal: MtprotoSendProposal): string {
    const recipient = USERNAME_RE.test(proposal.target)
      ? `@${proposal.target}`
      : proposal.target;
    return `Review Telegram message before sending:\nTo: ${recipient}\nMessage: ${proposal.text}\n\nTo send it, send /confirmsend ${id}\nUse /cancel to discard. This confirmation expires after 10 minutes.`;
  }

  async consumeAndSend(
    ownerId: string,
    id: string,
    signal?: AbortSignal,
    now = new Date(),
  ): Promise<string> {
    await this.channels.ensureWorkOwner(this.db, ownerId);
    this.assertDmSendEnabled();
    if (!UUID_RE.test(id)) {
      throw new UserError(
        'INVALID_SEND_ID',
        'Use /confirmsend <confirmation ID> from the review message.',
      );
    }

    // Consume PendingAction inside a short locked transaction BEFORE invoking
    // MTProto sendMessage so double-tapping Confirm can never send duplicates.
    const proposal = await this.db.$transaction(async (tx) => {
      await this.channels.ensureWorkOwner(tx, ownerId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ownerId}))`;
      const row = await tx.$queryRaw<
        { id: string }[]
      >`SELECT "id" FROM "PendingAction" WHERE "ownerId" = ${ownerId}::uuid AND "id" = ${id}::uuid FOR UPDATE`;
      if (!row.length) {
        throw new UserError(
          'SEND_NOT_FOUND',
          'That send confirmation is unavailable or already used. Send /tgsend to prepare a new one.',
        );
      }
      const pending = await tx.pendingAction.findUniqueOrThrow({
        where: { id },
      });
      if (pending.expiresAt <= now) {
        throw new UserError(
          'SEND_EXPIRED',
          'That send confirmation expired. Send /tgsend to prepare a new one.',
        );
      }
      const parsed = mtprotoSendProposalSchema.safeParse(pending.proposal);
      if (!parsed.success) {
        throw new UserError(
          'INVALID_SEND_PROPOSAL',
          'This is not a Telegram send confirmation. Finish the pending action or use /cancel.',
        );
      }
      const allowlist = this.config.values.MTPROTO_SEND_ALLOWLIST;
      if (allowlist.length > 0 && !allowlist.includes(parsed.data.target)) {
        throw new UserError(
          'MTPROTO_SEND_NOT_ALLOWLISTED',
          'Recipient is not in MTPROTO_SEND_ALLOWLIST.',
        );
      }
      this.assertSendRateLimit(ownerId, now);
      await tx.pendingAction.delete({ where: { id } });
      return parsed.data;
    });

    let sent;
    try {
      sent = await this.client.sendDirectMessage(
        {
          target: proposal.target,
          text: proposal.text,
          timeoutMs: this.config.values.MTPROTO_REQUEST_TIMEOUT_MS,
        },
        signal,
      );
    } catch (error) {
      this.mapClientError(error, 'Could not send Telegram message.');
    }

    this.recordSend(ownerId, now);
    return `Sent Telegram message to ${sent.username ? `@${sent.username}` : sent.title}.`;
  }
}
