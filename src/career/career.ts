import { Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import { Authorization } from '../auth/auth.js';
import { UserError } from '../common/errors.js';
import { AppConfig } from '../config/config.js';
import { Database } from '../database/database.js';
import type { RequestContext } from '../tasks/contracts.js';
import { clean, object } from '../work/http.js';
import { scoreVacancy } from './matching.js';

const PAGE_SIZE = 10;
const MAX_RESPONSE_BYTES = 1024 * 1024;

export type CareerSearch = {
  query: string;
  area: string | null;
  page: number;
  orderBy?: 'publication_time';
};

/** User input supplies search terms and numeric HH directory IDs, never URLs. */
export function parseCareerSearch(
  input: string,
  defaultArea: string | null = '97',
): CareerSearch {
  if (input.length > 300)
    throw new UserError(
      'CAREER_QUERY',
      'Keep the job search under 300 characters.',
    );
  const words = input.trim().split(/\s+/).filter(Boolean);
  const terms: string[] = [];
  let area = defaultArea; // Official HH /areas/97 is Uzbekistan.
  let page = 1;
  let hasArea = false;
  let hasPage = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (word === '--area' && !hasArea) {
      const next = words[++i];
      if (next === 'all') area = null;
      else if (next && /^[1-9]\d{0,5}$/.test(next)) area = next;
      else
        throw new UserError(
          'CAREER_QUERY',
          'Use --area <HH area ID> or --area all.',
        );
      hasArea = true;
    } else if (word === '--page' && !hasPage) {
      const next = words[++i];
      if (!next || !/^(?:[1-9]|1\d|20)$/.test(next))
        throw new UserError('CAREER_QUERY', 'Use a page number from 1 to 20.');
      page = Number(next);
      hasPage = true;
    } else if (word.startsWith('--')) {
      throw new UserError(
        'CAREER_QUERY',
        'Use /jobs <search> [--area <ID|all>] [--page 1-20].',
      );
    } else terms.push(word);
  }
  const query = terms.join(' ');
  if (
    !query ||
    query.length > 200 ||
    [...query].some((character) => {
      const code = character.codePointAt(0)!;
      return code < 32 || code === 127;
    })
  )
    throw new UserError(
      'CAREER_QUERY',
      'Use /jobs <role or skills>, for example /jobs TypeScript developer.',
    );
  return { query, area, page };
}

@Injectable()
export class CareerHttp {
  private rateLimitedUntil = 0;

  constructor(private readonly config: AppConfig) {}

  async search(params: CareerSearch): Promise<unknown> {
    if (Date.now() < this.rateLimitedUntil)
      throw new UserError(
        'CAREER_RATE_LIMIT',
        'HeadHunter is rate limiting requests. Please wait and try again later.',
      );
    const url = new URL('https://api.hh.ru/vacancies');
    url.search = new URLSearchParams({
      text: params.query,
      per_page: String(PAGE_SIZE),
      page: String(params.page - 1),
      ...(params.orderBy ? { order_by: params.orderBy } : {}),
      ...(params.area ? { area: params.area } : {}),
    }).toString();
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': this.config.values.HH_USER_AGENT,
          Accept: 'application/json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(this.config.values.WORK_REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new UserError(
        'CAREER_UNAVAILABLE',
        'HeadHunter could not be reached. Please try again later.',
      );
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 429) {
        const retryAfter = response.headers.get('retry-after');
        const seconds =
          retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : NaN;
        const until =
          retryAfter && !Number.isFinite(seconds)
            ? Date.parse(retryAfter)
            : NaN;
        const delay = Number.isFinite(seconds)
          ? seconds * 1000
          : Number.isFinite(until)
            ? until - Date.now()
            : 0;
        this.rateLimitedUntil =
          Date.now() +
          (Number.isFinite(delay) ? Math.max(60000, delay) : 60000);
        throw new UserError(
          'CAREER_RATE_LIMIT',
          'HeadHunter is rate limiting requests. Please wait and try again later.',
        );
      }
      if (response.status === 401 || response.status === 403)
        throw new UserError(
          'CAREER_ACCESS',
          'HeadHunter rejected access to vacancy search. It may require verification or authorization; please try again later.',
        );
      throw new UserError(
        'CAREER_UNAVAILABLE',
        'HeadHunter vacancy search is currently unavailable. Please try again later.',
      );
    }
    const size = Number(response.headers.get('content-length') ?? 0);
    if (
      !Number.isFinite(size) ||
      size < 0 ||
      size > MAX_RESPONSE_BYTES ||
      !response.body
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw new UserError(
        'CAREER_RESPONSE',
        'HeadHunter returned an unreadable search response.',
      );
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        length += part.value.byteLength;
        if (length > MAX_RESPONSE_BYTES) throw new Error('RESPONSE_TOO_LARGE');
        chunks.push(part.value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } catch {
      throw new UserError(
        'CAREER_RESPONSE',
        'HeadHunter returned an unreadable search response.',
      );
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
}

function safeText(value: unknown, max: number): string {
  return clean(value, max).replace(
    /\b(?:https?:\/\/|www\.)\S+/gi,
    '[link removed]',
  );
}

function vacancyUrl(value: unknown, id: string): string | null {
  if (typeof value !== 'string' || value.length > 500) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !['hh.uz', 'hh.ru'].includes(url.hostname.toLowerCase()) ||
      url.pathname !== `/vacancy/${id}`
    )
      return null;
    return `https://${url.hostname.toLowerCase()}/vacancy/${id}`;
  } catch {
    return null;
  }
}

function salaryText(value: unknown): string {
  const s = object(value);
  const from =
    typeof s.from === 'number' && Number.isSafeInteger(s.from) && s.from >= 0
      ? s.from
      : null;
  const to =
    typeof s.to === 'number' && Number.isSafeInteger(s.to) && s.to >= 0
      ? s.to
      : null;
  const currency =
    typeof s.currency === 'string' && /^[A-Z]{3,5}$/.test(s.currency)
      ? s.currency
      : '';
  if (from === null && to === null) return 'Salary not specified';
  if (!currency || (from !== null && to !== null && from > to))
    return 'Salary details unavailable';
  const range =
    from !== null && to !== null
      ? `${from}–${to}`
      : from !== null
        ? `from ${from}`
        : `up to ${to}`;
  return `${range} ${currency}${typeof s.gross === 'boolean' ? (s.gross ? ' gross' : ' net') : ''}`;
}

export function formatResult(
  row: Record<string, unknown>,
  timezone: string,
): string | null {
  const id =
    typeof row.id === 'string' && /^[1-9]\d{0,19}$/.test(row.id)
      ? row.id
      : null;
  if (!id) return null;
  const url = vacancyUrl(row.alternate_url, id);
  const title = safeText(row.name, 180);
  if (!url || !title) return null;
  const employer =
    safeText(object(row.employer).name, 120) || 'Employer not specified';
  const area = safeText(object(row.area).name, 100) || 'Location not specified';
  const published =
    typeof row.published_at === 'string'
      ? DateTime.fromISO(row.published_at, { setZone: true }).setZone(timezone)
      : null;
  return `${title}\n${employer} · ${area} · ${salaryText(row.salary)}${published?.isValid ? `\nPublished ${published.toFormat('yyyy-MM-dd HH:mm')} (${timezone})` : ''}\n${url}`;
}

@Injectable()
export class CareerService {
  constructor(
    private readonly auth: Authorization,
    private readonly db: Database,
    private readonly http: CareerHttp,
  ) {}

  /** Provider IO stays outside application transactions. */
  async prepare(
    ctx: RequestContext,
    input: string,
  ): Promise<{ kind: 'reply'; text: string }> {
    await this.auth.requireOwner(this.db, ctx.ownerId);
    const preferences = await this.db.careerPreference.findUnique({
      where: { ownerId: ctx.ownerId },
    });
    const defaultArea =
      preferences?.areaId === 'all' ? null : (preferences?.areaId ?? '97');
    const search = parseCareerSearch(input, defaultArea);
    const explicitArea = input.split(/\s+/).includes('--area');
    const scopeChoice = explicitArea
      ? 'requested area'
      : preferences?.areaId
        ? 'saved area preference'
        : 'default area';
    const response = object(await this.http.search(search));
    await this.auth.requireOwner(this.db, ctx.ownerId);
    if (
      !Array.isArray(response.items) ||
      !Number.isSafeInteger(response.found) ||
      Number(response.found) < 0
    )
      throw new UserError(
        'CAREER_RESPONSE',
        'HeadHunter returned an unexpected search response.',
      );
    const found = Number(response.found);
    const raw = response.items.slice(0, PAGE_SIZE);
    const seen = new Set<string>();
    const formatted = raw.flatMap((entry: unknown) => {
      const row = object(entry);
      const id = typeof row.id === 'string' ? row.id : '';
      if (seen.has(id)) return [];
      const item = formatResult(row, ctx.timezone);
      if (!item) return [];
      seen.add(id);
      const match = preferences ? scoreVacancy(preferences, row) : null;
      const explanation = match
        ? `\nMatch ${match.points}/${match.possible}: ${match.evidence.length ? match.evidence.join(', ') : 'no preference phrases found'}${match.absent.length ? `; not shown in preview: ${match.absent.join(', ')}` : ''}`
        : '';
      return [{ text: item + explanation, points: match?.points ?? 0 }];
    });
    const scope =
      search.area === '97'
        ? 'Uzbekistan'
        : search.area
          ? `area ${search.area}`
          : 'all areas';
    if (!formatted.length) {
      if (raw.length || found > 0)
        return {
          kind: 'reply',
          text: `HeadHunter reported ${found} matches for ${scope} (${scopeChoice}), but this page has no usable vacancy links. Try another page or search.`,
        };
      return {
        kind: 'reply',
        text: `No HeadHunter matches for ${scope} (${scopeChoice}). Try different search words or --area all.`,
      };
    }
    const partial =
      formatted.length < raw.length
        ? '\nSome results were omitted because their details or links were invalid.'
        : '';
    const more =
      found > search.page * PAGE_SIZE && search.page < 20
        ? `\nMore: /jobs ${search.query} --area ${search.area ?? 'all'} --page ${search.page + 1}`
        : '';
    const isScored =
      !!preferences &&
      (preferences.roles.length > 0 ||
        preferences.skills.length > 0 ||
        preferences.remote);
    if (isScored) formatted.sort((a, b) => b.points - a.points);
    return {
      kind: 'reply',
      text: `HeadHunter: ${found} matches, ${scope} (${scopeChoice}), page ${search.page}. ${isScored ? 'Literal preference matches sort this page only; missing preview evidence does not mean you are unqualified.' : 'Results are provider search results, not AI rankings.'}\n\n${formatted.map((item) => item.text).join('\n\n')}${partial}${more}`,
    };
  }
}
