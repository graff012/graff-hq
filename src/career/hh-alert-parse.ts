export interface HhAlertVacancy {
  vacancyId: string;
  title: string;
  url: string;
}

export interface HhAlertEmail {
  gmailId: string;
  vacancies: HhAlertVacancy[];
}

function decodeBase64Url(value: string): string {
  try {
    return Buffer.from(
      value.replace(/-/g, '+').replace(/_/g, '/'),
      'base64',
    ).toString('utf8');
  } catch {
    return '';
  }
}

function payloadText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const record = payload as Record<string, unknown>;
  const mime = record.mimeType;
  const textual =
    typeof mime !== 'string' ||
    mime === 'text/html' ||
    mime === 'text/plain' ||
    mime.startsWith('multipart/');
  const chunks: string[] = [];
  if (textual) {
    const body = record.body;
    if (body && typeof body === 'object') {
      const data = (body as Record<string, unknown>).data;
      if (typeof data === 'string') chunks.push(decodeBase64Url(data));
    }
  }
  const parts = record.parts;
  if (Array.isArray(parts))
    for (const part of parts) chunks.push(payloadText(part));
  return chunks.join('\n');
}

function plainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&laquo;|&raquo;/gi, '"')
    .replace(/&#(\d{1,6});/g, (_, code: string) => {
      const point = Number(code);
      return Number.isInteger(point) && point > 0 && point <= 0x10ffff
        ? String.fromCodePoint(point)
        : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function vacancyLink(value: string): { id: string; url: string } | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    !/^(?:[a-z0-9-]+\.)?hh\.(?:ru|uz)$/i.test(url.hostname)
  )
    return null;
  const match = /^\/vacancy\/([1-9]\d{0,19})\/?$/.exec(url.pathname);
  if (!match) return null;
  const host = /hh\.uz$/i.test(url.hostname) ? 'hh.uz' : 'hh.ru';
  return {
    id: match[1]!,
    url: `https://${host}/vacancy/${match[1]}`,
  };
}

function resolveVacancyHref(value: string): { id: string; url: string } | null {
  const decoded = value
    .replace(/&amp;/gi, '&')
    .replace(/%2F/gi, '/')
    .replace(/%3A/gi, ':');
  const direct = vacancyLink(decoded);
  if (direct) return direct;
  const embedded =
    /(?:https?:\/\/)?(?:[a-z0-9-]+\.)?hh\.(ru|uz)\/vacancy\/([1-9]\d{0,19})/i.exec(
      decoded,
    );
  if (!embedded) return null;
  return {
    id: embedded[2]!,
    url: `https://hh.${embedded[1]!.toLowerCase()}/vacancy/${embedded[2]}`,
  };
}

export function parseHhVacancyText(raw: string): HhAlertVacancy[] {
  const found = new Map<string, HhAlertVacancy>();
  const anchor = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of raw.matchAll(anchor)) {
    const link = resolveVacancyHref(match[1]!);
    if (!link || found.has(link.id)) continue;
    const title = plainText(match[2]!).slice(0, 300);
    found.set(link.id, {
      vacancyId: link.id,
      title: title || `HH vacancy ${link.id}`,
      url: link.url,
    });
    if (found.size >= 30) break;
  }
  if (found.size < 30) {
    const bare =
      /https?:\/\/(?:[a-z0-9-]+\.)?hh\.(?:ru|uz)\/vacancy\/[1-9]\d{0,19}/gi;
    for (const match of raw.matchAll(bare)) {
      const link = vacancyLink(match[0]);
      if (!link || found.has(link.id)) continue;
      const index = match.index ?? 0;
      const lineStart = raw.lastIndexOf('\n', index);
      let title = plainText(raw.slice(lineStart + 1, index)).trim();
      if (!title) {
        const previousStart = raw.lastIndexOf('\n', lineStart - 1);
        title = plainText(raw.slice(previousStart + 1, lineStart)).trim();
      }
      found.set(link.id, {
        vacancyId: link.id,
        title: title.slice(-200) || `HH vacancy ${link.id}`,
        url: link.url,
      });
      if (found.size >= 30) break;
    }
  }
  return [...found.values()];
}

export function parseHhAlertEmail(
  message: Record<string, unknown>,
): HhAlertEmail | null {
  const gmailId = message.id;
  if (typeof gmailId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(gmailId))
    return null;
  const payload = message.payload;
  if (!payload || typeof payload !== 'object') return null;
  const raw = payloadText(payload);
  if (!raw) return null;
  return { gmailId, vacancies: parseHhVacancyText(raw) };
}
