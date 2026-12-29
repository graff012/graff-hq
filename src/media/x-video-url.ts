export interface ParsedXVideoUrl {
  statusId: string;
  canonicalUrl: string;
}

export type XVideoCommand =
  { kind: 'status' } | { kind: 'extract'; rawUrl: string } | { kind: 'usage' };

const ALLOWED_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
  'fxtwitter.com',
  'vxtwitter.com',
  'fixupx.com',
]);

const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
const STATUS_ID_RE = /^[1-9]\d{0,19}$/;
const VIDEO_INDEX_RE = /^[1-9]$/;

/** Parse and strictly canonicalize an HTTPS X (Twitter) post URL. */
export function parseXVideoUrl(raw: string): ParsedXVideoUrl | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /\s/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) return null;

  const segments = url.pathname.replace(/\/+$/, '').split('/').filter(Boolean);
  let statusId: string | null = null;

  if (segments[0] === 'i') {
    if (segments.length === 3 && segments[1] === 'status') {
      statusId = segments[2]!;
    } else if (
      segments.length === 5 &&
      segments[1] === 'status' &&
      segments[3] === 'video' &&
      VIDEO_INDEX_RE.test(segments[4]!)
    ) {
      statusId = segments[2]!;
    } else if (
      segments.length === 4 &&
      segments[1] === 'web' &&
      segments[2] === 'status'
    ) {
      statusId = segments[3]!;
    } else if (
      segments.length === 6 &&
      segments[1] === 'web' &&
      segments[2] === 'status' &&
      segments[4] === 'video' &&
      VIDEO_INDEX_RE.test(segments[5]!)
    ) {
      statusId = segments[3]!;
    }
  } else if (HANDLE_RE.test(segments[0] ?? '')) {
    if (
      segments.length === 3 &&
      (segments[1] === 'status' || segments[1] === 'statuses')
    ) {
      statusId = segments[2]!;
    } else if (
      segments.length === 5 &&
      segments[1] === 'status' &&
      segments[3] === 'video' &&
      VIDEO_INDEX_RE.test(segments[4]!)
    ) {
      statusId = segments[2]!;
    }
  }

  if (!statusId || !STATUS_ID_RE.test(statusId)) return null;
  return {
    statusId,
    canonicalUrl: `https://x.com/i/status/${statusId}`,
  };
}

/** Detect a message containing only a single X (Twitter) post URL. */
export function extractBareXVideoUrl(text: string): ParsedXVideoUrl | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith('/') || /\s/.test(trimmed)) return null;
  return parseXVideoUrl(trimmed);
}

/** Parse `/xvideo` Telegram commands. */
export function parseXVideoCommand(text: string): XVideoCommand | null {
  const match = /^\/xvideo(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const args = (match[1] ?? '').trim();
  if (!args) return { kind: 'usage' };
  if (/^status$/i.test(args)) return { kind: 'status' };
  return { kind: 'extract', rawUrl: args };
}
