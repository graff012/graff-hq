import {
  parseResearchCommand,
  renderResearchResults,
} from '../src/research/commands.js';
import { validateResearchUrl } from '../src/research/research.js';
import type { ResearchItem } from '../src/generated/prisma/client.js';

describe('manual research inputs', () => {
  test('accepts public-looking HTTPS references, retaining a fragment and removing tracking only for deduplication', () => {
    const link = validateResearchUrl(
      'https://Example.COM/article?utm_source=reader&id=2#section',
    );
    expect(link).toEqual({
      sourceUrl: 'https://example.com/article?utm_source=reader&id=2#section',
      canonicalUrl: 'https://example.com/article?id=2#section',
      sourceDomain: 'example.com',
    });
  });
  test.each([
    'http://example.com/article',
    'https://user:password@example.com/',
    'https://localhost/',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://server.internal/',
    'https://example.com/?access_token=secret',
    'https://example.com/contains whitespace',
  ])('rejects unsafe or malformed reference %s', (url) => {
    expect(() => validateResearchUrl(url)).toThrow('INVALID_RESEARCH_URL');
  });
  test('parses addition, search, paging, explicit lookup and news alias', () => {
    expect(
      parseResearchCommand('/research add https://example.com/item My note'),
    ).toEqual({
      kind: 'add',
      url: 'https://example.com/item',
      note: 'My note',
    });
    expect(parseResearchCommand('/research --page 2 AI')).toEqual({
      kind: 'search',
      query: 'AI',
      page: 2,
      number: null,
    });
    expect(parseResearchCommand('/news AI')).toEqual({
      kind: 'search',
      query: 'AI',
      page: 1,
      number: null,
    });
    expect(parseResearchCommand('/research view 4')).toEqual({
      kind: 'search',
      query: '',
      page: 1,
      number: 4,
    });
    expect(() => parseResearchCommand('/research view 0')).toThrow(
      'INVALID_RESEARCH_QUERY',
    );
    expect(parseResearchCommand('/tasks')).toBeNull();
  });
  test('labels user-supplied commentary and does not invent a headline', () => {
    const item = {
      number: 2,
      sourceDomain: 'example.com',
      sourceUrl: 'https://example.com/a',
      note: 'An observation',
    } as ResearchItem;
    const rendered = renderResearchResults([item], {
      kind: 'search',
      query: '',
      page: 1,
      number: null,
    });
    expect(rendered).toContain('Your note: An observation');
    expect(rendered).toContain('content has not been fetched');
    expect(rendered).toContain('https://example.com/a');
  });
});
