import 'reflect-metadata';
import { jest } from '@jest/globals';
import {
  CareerHttp,
  CareerService,
  parseCareerSearch,
} from '../src/career/career.js';
import { UserError } from '../src/common/errors.js';
import type { Authorization } from '../src/auth/auth.js';
import type { Database } from '../src/database/database.js';
import { makeConfig } from './helpers.js';

const ctx = {
  ownerId: 'owner',
  requestId: 'request',
  sourceKey: 'request',
  receivedAt: new Date('2026-10-27T00:00:00Z'),
  timezone: 'Asia/Tashkent',
};
const ok = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const emptyDatabase = {
  careerPreference: { findUnique: async () => null },
} as unknown as Database;
afterEach(() => jest.restoreAllMocks());

describe('HeadHunter vacancy search', () => {
  test('searches Uzbekistan by default, with explicit area and page options', () => {
    expect(parseCareerSearch('TypeScript developer')).toEqual({
      query: 'TypeScript developer',
      area: '97',
      page: 1,
    });
    expect(parseCareerSearch('Python --area all --page 2')).toEqual({
      query: 'Python',
      area: null,
      page: 2,
    });
    expect(parseCareerSearch('Python --area 2759')).toEqual({
      query: 'Python',
      area: '2759',
      page: 1,
    });
    expect(() => parseCareerSearch('')).toThrow('CAREER_QUERY');
    expect(() =>
      parseCareerSearch('Python --area https://evil.example'),
    ).toThrow('CAREER_QUERY');
    expect(() => parseCareerSearch('Python --page 21')).toThrow('CAREER_QUERY');
    expect(() => parseCareerSearch('Python --page 2 --page 3')).toThrow(
      'CAREER_QUERY',
    );
  });
  test('uses one bounded GET against fixed API origin, includes identity, and allows no redirects', async () => {
    const mock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(ok({ found: 0, items: [] }));
    const http = new CareerHttp(
      makeConfig({ HH_USER_AGENT: 'GRAFF-HQ/0.3 (contact@example.com)' }),
    );
    await http.search(
      parseCareerSearch('TypeScript developer --area 97 --page 2'),
    );
    const [url, options] = mock.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.origin + parsed.pathname).toBe('https://api.hh.ru/vacancies');
    expect(parsed.searchParams.get('text')).toBe('TypeScript developer');
    expect(parsed.searchParams.get('area')).toBe('97');
    expect(parsed.searchParams.get('page')).toBe('1');
    expect(parsed.searchParams.get('per_page')).toBe('10');
    expect(options).toMatchObject({
      method: 'GET',
      redirect: 'error',
      headers: { 'User-Agent': 'GRAFF-HQ/0.3 (contact@example.com)' },
    });
    expect(options?.signal).toBeInstanceOf(AbortSignal);
  });
  test.each([
    [403, 'CAREER_ACCESS'],
    [429, 'CAREER_RATE_LIMIT'],
    [500, 'CAREER_UNAVAILABLE'],
  ])('provides explicit safe response for HTTP %s', async (status, code) => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        ok({ error: 'private provider details' }, status as number),
      );
    const http = new CareerHttp(makeConfig());
    await expect(
      http.search(parseCareerSearch('engineer')),
    ).rejects.toMatchObject({ code });
  });
  test('backs off after rate limiting rather than hammering the provider', async () => {
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response('{}', { status: 429, headers: { 'Retry-After': '120' } }),
      );
    const http = new CareerHttp(makeConfig());
    await expect(
      http.search(parseCareerSearch('engineer')),
    ).rejects.toMatchObject({ code: 'CAREER_RATE_LIMIT' });
    await expect(
      http.search(parseCareerSearch('engineer')),
    ).rejects.toMatchObject({ code: 'CAREER_RATE_LIMIT' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  test('rejects excessive, malformed and timed out responses', async () => {
    const mock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('x'.repeat(1024 * 1024 + 1)))
      .mockResolvedValueOnce(new Response('broken'))
      .mockRejectedValueOnce(new Error('failure with private details'));
    const http = new CareerHttp(makeConfig());
    for (const code of [
      'CAREER_RESPONSE',
      'CAREER_RESPONSE',
      'CAREER_UNAVAILABLE',
    ])
      await expect(
        http.search(parseCareerSearch('engineer')),
      ).rejects.toMatchObject({ code });
    expect(mock).toHaveBeenCalledTimes(3);
  });
  test('enforces owner authorization before and after provider access', async () => {
    let calls = 0;
    const auth = {
      requireOwner: async () => {
        if (++calls === 2) throw new UserError('FORBIDDEN', 'Disabled');
      },
    } as unknown as Authorization;
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(ok({ found: 0, items: [] }));
    const service = new CareerService(
      auth,
      emptyDatabase,
      new CareerHttp(makeConfig()),
    );
    await expect(service.prepare(ctx, 'developer')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    calls = 1;
    fetcher.mockClear();
    await expect(service.prepare(ctx, 'developer')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
  test('reports real results with source-provided safe links and omits malicious or missing URLs', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      ok({
        found: 2,
        items: [
          {
            id: '123',
            name: 'Backend Engineer',
            employer: { name: 'Acme' },
            area: { name: 'Tashkent' },
            salary: { from: 1000, to: 2000, currency: 'USD', gross: true },
            published_at: '2026-10-27T10:00:00+0500',
            alternate_url: 'https://hh.uz/vacancy/123?tracking=1',
            description: 'PRIVATE BODY',
          },
          {
            id: '124',
            name: 'Fake',
            alternate_url: 'https://evil.example/vacancy/124',
          },
        ],
      }),
    );
    const auth = {
      requireOwner: async () => undefined,
    } as unknown as Authorization;
    const service = new CareerService(
      auth,
      emptyDatabase,
      new CareerHttp(makeConfig()),
    );
    const result = await service.prepare(ctx, 'backend');
    expect(result.text).toContain('Backend Engineer');
    expect(result.text).toContain('1000–2000 USD gross');
    expect(result.text).toContain('Published 2026-10-27 10:00 (Asia/Tashkent)');
    expect(result.text).toContain('https://hh.uz/vacancy/123');
    expect(result.text).not.toContain('tracking');
    expect(result.text).not.toContain('evil.example');
    expect(result.text).not.toContain('PRIVATE BODY');
    expect(result.text).toContain('omitted');
  });
  test('does not claim that a malformed or missing-link page is an empty search', async () => {
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok({ items: [] }))
      .mockResolvedValueOnce(
        ok({ found: 1, items: [{ id: '123', name: 'Job' }] }),
      );
    const auth = {
      requireOwner: async () => undefined,
    } as unknown as Authorization;
    const service = new CareerService(
      auth,
      emptyDatabase,
      new CareerHttp(makeConfig()),
    );
    await expect(service.prepare(ctx, 'developer')).rejects.toMatchObject({
      code: 'CAREER_RESPONSE',
    });
    expect((await service.prepare(ctx, 'developer')).text).toContain(
      'no usable vacancy links',
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  test('ranks only the returned page by explainable saved preferences, and a requested area overrides the saved area', async () => {
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      ok({
        found: 2,
        items: [
          {
            id: '11',
            name: 'Backend Engineer',
            alternate_url: 'https://hh.uz/vacancy/11',
            snippet: { requirement: 'JavaScript' },
          },
          {
            id: '12',
            name: 'Backend Engineer',
            alternate_url: 'https://hh.uz/vacancy/12',
            schedule: { id: 'remote' },
            snippet: {
              requirement:
                'Experience with <highlighttext>Java</highlighttext> and Python',
            },
          },
        ],
      }),
    );
    const auth = {
      requireOwner: async () => undefined,
    } as unknown as Authorization;
    const db = {
      careerPreference: {
        findUnique: async () => ({
          roles: ['Backend Engineer'],
          skills: ['Java', 'Python'],
          areaId: '2759',
          remote: true,
        }),
      },
    } as unknown as Database;
    const service = new CareerService(auth, db, new CareerHttp(makeConfig()));
    const result = await service.prepare(ctx, 'backend --area all');
    expect(result.text).toContain('all areas (requested area)');
    expect(result.text).toContain('sort this page only');
    expect(result.text).toContain(
      'Match 4/4: role: Backend Engineer, skill: Java, skill: Python, remote schedule',
    );
    expect(result.text).toContain(
      'Match 1/4: role: Backend Engineer; not shown in preview: Java, Python, remote schedule',
    );
    expect(result.text.indexOf('/vacancy/12')).toBeLessThan(
      result.text.indexOf('/vacancy/11'),
    );
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(url.searchParams.get('text')).toBe('backend');
    expect(url.searchParams.has('area')).toBe(false);
    expect(url.searchParams.toString()).not.toContain('Java');
  });
  test('uses an explicitly saved area preference without making roles and skills provider query terms', async () => {
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(ok({ found: 0, items: [] }));
    const auth = {
      requireOwner: async () => undefined,
    } as unknown as Authorization;
    const db = {
      careerPreference: {
        findUnique: async () => ({
          roles: ['Private role'],
          skills: ['Private skill'],
          areaId: '2759',
          remote: true,
        }),
      },
    } as unknown as Database;
    const result = await new CareerService(
      auth,
      db,
      new CareerHttp(makeConfig()),
    ).prepare(ctx, 'backend');
    expect(result.text).toContain('area 2759 (saved area preference)');
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(url.searchParams.get('area')).toBe('2759');
    expect(url.searchParams.get('text')).toBe('backend');
    expect(url.search).not.toContain('Private');
  });
});
