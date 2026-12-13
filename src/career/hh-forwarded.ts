import type { MessageEntity, MessageOrigin } from 'grammy/types';
import { z } from 'zod';
import { safeText } from '../tasks/contracts.js';

// Transport-only marker. Direct text starting with it is rejected by Inbox.
export const HH_FORWARDED_PREFIX = '\u0001hh-forwarded:';
const BOT_USERNAME = 'hh_rabota_bot';

const payload = z.strictObject({
  text: z.string().min(1).max(3500).refine(safeText),
  urls: z.array(z.string().url().max(2000)).max(30),
  forwardedAt: z.number().int().min(1).max(253402300799),
});
export type HhForwarded = z.infer<typeof payload>;

function hhUrls(text: string, entities: MessageEntity[] | undefined): string[] {
  const urls = new Set<string>();
  for (const entity of entities ?? []) {
    if (entity.type === 'text_link') urls.add(entity.url);
    if (entity.type === 'url') {
      const value = text.slice(entity.offset, entity.offset + entity.length);
      try {
        const url = new URL(value);
        if (/^(?:[a-z0-9-]+\.)?hh\.(?:ru|uz)$/i.test(url.hostname))
          urls.add(url.toString());
      } catch {
        // Ignore malformed entity URLs.
      }
    }
  }
  return [...urls].slice(0, 30);
}

/** Accept only text forwarded from the official HH job-search bot. */
export function encodeForwardedHh(
  origin: MessageOrigin,
  text: string | undefined,
  entities: MessageEntity[] | undefined,
): string | null {
  if (
    origin.type !== 'user' ||
    !origin.sender_user.is_bot ||
    origin.sender_user.username?.toLowerCase() !== BOT_USERNAME ||
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 3500
  )
    return null;
  const parsed = payload.safeParse({
    text: text.trim(),
    urls: hhUrls(text, entities),
    forwardedAt: origin.date,
  });
  if (!parsed.success) return null;
  const encoded = `${HH_FORWARDED_PREFIX}${JSON.stringify(parsed.data)}`;
  return encoded.length <= 4097 ? encoded : null;
}

export function decodeForwardedHh(text: string): HhForwarded | null {
  if (!text.startsWith(HH_FORWARDED_PREFIX)) return null;
  try {
    const result = payload.safeParse(
      JSON.parse(text.slice(HH_FORWARDED_PREFIX.length)),
    );
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function forwardedHhText(value: HhForwarded): string {
  return [value.text, ...value.urls].join('\n');
}
