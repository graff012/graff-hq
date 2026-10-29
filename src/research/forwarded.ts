import type { MessageOrigin } from 'grammy/types';
import { z } from 'zod';
import { safeText } from '../tasks/contracts.js';

// Transport-only marker. Direct text starting with it is rejected by Inbox.
export const FORWARDED_RESEARCH_PREFIX = '\u0001forwarded-research:';

const payload = z.strictObject({
  url: z.string().regex(/^https:\/\/t\.me\/[a-z0-9_]{5,32}\/[1-9]\d{0,15}$/),
  excerpt: z.string().min(1).max(2000).refine(safeText),
  publishedAt: z.number().int().min(1).max(253402300799),
});
export type ForwardedResearch = z.infer<typeof payload>;

/** Accept only text forwarded from a publicly addressable Telegram channel. */
export function encodeForwardedChannel(
  origin: MessageOrigin,
  text: string | undefined,
): string | null {
  if (
    origin.type !== 'channel' ||
    origin.chat.type !== 'channel' ||
    !origin.chat.username ||
    !/^[a-zA-Z0-9_]{5,32}$/.test(origin.chat.username) ||
    !Number.isSafeInteger(origin.message_id) ||
    origin.message_id < 1 ||
    !Number.isSafeInteger(origin.date) ||
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 2000
  )
    return null;
  const parsed = payload.safeParse({
    url: `https://t.me/${origin.chat.username.toLowerCase()}/${origin.message_id}`,
    excerpt: text.trim(),
    publishedAt: origin.date,
  });
  if (!parsed.success) return null;
  const encoded = `${FORWARDED_RESEARCH_PREFIX}${JSON.stringify(parsed.data)}`;
  // Inbox retains at most 4097 characters; never store a truncated envelope.
  return encoded.length <= 4097 ? encoded : null;
}

/** Do not accept a payload with arbitrary URLs or unexpected fields. */
export function decodeForwardedChannel(text: string): ForwardedResearch | null {
  if (!text.startsWith(FORWARDED_RESEARCH_PREFIX)) return null;
  try {
    const result = payload.safeParse(
      JSON.parse(text.slice(FORWARDED_RESEARCH_PREFIX.length)),
    );
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
