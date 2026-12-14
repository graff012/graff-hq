export interface ParsedYoutubeUrl {
  videoId: string;
  canonicalUrl: string;
}

export type YoutubeAudioCommand =
  { kind: 'status' } | { kind: 'extract'; rawUrl: string } | { kind: 'usage' };

const ALLOWED_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** Parse and strictly canonicalize an HTTPS YouTube video URL. */
export function parseYoutubeUrl(raw: string): ParsedYoutubeUrl | null {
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

  let videoId: string | null = null;
  if (host === 'youtu.be') {
    if (segments.length === 1) videoId = segments[0]!;
  } else if (segments.length === 1 && segments[0] === 'watch') {
    const vParams = url.searchParams.getAll('v');
    if (vParams.length === 1) videoId = vParams[0]!;
  } else if (
    segments.length === 2 &&
    (segments[0] === 'live' || segments[0] === 'shorts')
  ) {
    videoId = segments[1]!;
  }

  if (!videoId || !VIDEO_ID_RE.test(videoId)) return null;
  return {
    videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

/** Detect a message containing only a single YouTube URL (no surrounding text or command). */
export function extractBareYoutubeUrl(text: string): ParsedYoutubeUrl | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith('/') || /\s/.test(trimmed)) return null;
  return parseYoutubeUrl(trimmed);
}

/** Parse `/ytaudio` Telegram commands. */
export function parseYoutubeAudioCommand(
  text: string,
): YoutubeAudioCommand | null {
  const match = /^\/ytaudio(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const args = (match[1] ?? '').trim();
  if (!args) return { kind: 'usage' };
  if (/^status$/i.test(args)) return { kind: 'status' };
  return { kind: 'extract', rawUrl: args };
}
