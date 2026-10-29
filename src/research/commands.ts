import { UserError } from '../common/errors.js';
import type { ResearchItem } from '../generated/prisma/client.js';

export type ResearchCommand =
  | { kind: 'add'; url: string; note: string }
  | { kind: 'search'; query: string; page: number; number: number | null };

export function parseResearchCommand(text: string): ResearchCommand | null {
  const command = /^\/(research|news)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(
    text.trim(),
  );
  if (!command) return null;
  const args = (command[2] ?? '').trim();
  if (command[1]!.toLowerCase() === 'research' && /^add(?:\s|$)/i.test(args)) {
    const match = /^add\s+(\S+)(?:\s+([\s\S]*))?$/i.exec(args);
    if (!match)
      throw new UserError(
        'INVALID_RESEARCH',
        'Use /research add <https-url> [your note].',
      );
    return { kind: 'add', url: match[1]!, note: match[2] ?? '' };
  }
  if (/^view(?:\s|$)/i.test(args)) {
    const match = /^view\s+([1-9]\d{0,9})$/i.exec(args);
    const number = match ? Number(match[1]) : 0;
    if (!match || number > 2147483647)
      throw new UserError(
        'INVALID_RESEARCH_QUERY',
        'Use /research view <number>.',
      );
    return { kind: 'search', query: '', page: 1, number };
  }
  const pageMatch = /^--page\s+([1-9]\d{0,4})(?:\s+([\s\S]*))?$/i.exec(args);
  if (/^--page(?:\s|$)/i.test(args) && !pageMatch)
    throw new UserError(
      'INVALID_RESEARCH_QUERY',
      'Use /research --page <number> [search].',
    );
  const page = pageMatch ? Number(pageMatch[1]) : 1;
  if (page > 10000)
    throw new UserError(
      'INVALID_RESEARCH_QUERY',
      'Page must be between 1 and 10000.',
    );
  const query = (
    pageMatch ? (pageMatch[2] ?? '') : args.replace(/^list(?:\s+|$)/i, '')
  ).trim();
  if (query.length > 200)
    throw new UserError(
      'INVALID_RESEARCH_QUERY',
      'Search text must be 200 characters or fewer.',
    );
  return { kind: 'search', query, page, number: null };
}

export function renderResearchSaved(result: {
  item: ResearchItem;
  created: boolean;
}): string {
  const label =
    result.item.origin === 'TELEGRAM_CHANNEL'
      ? 'forwarded channel post'
      : 'research';
  return `${result.created ? 'Saved' : 'Already saved'} ${label} #${result.item.number}: ${result.item.sourceDomain}\n${result.item.sourceUrl}`;
}

export function researchNoteLabel(item: Pick<ResearchItem, 'origin'>): string {
  return item.origin === 'TELEGRAM_CHANNEL'
    ? 'Forwarded channel excerpt (untrusted)'
    : 'Your note';
}

export function renderResearchResults(
  items: ResearchItem[],
  command: Extract<ResearchCommand, { kind: 'search' }>,
): string {
  if (!items.length)
    return command.number === null
      ? 'No matching saved research. Add a link with /research add <https-url> [your note].'
      : 'Research item not found. Use /research to see your saved links.';
  const full = command.number !== null;
  const rows = items.slice(0, 10).map((item) => {
    const characters = [...item.note];
    const note =
      full || characters.length <= 220
        ? item.note
        : `${characters.slice(0, 220).join('')}…`;
    return `Research #${item.number} — ${item.sourceDomain}${item.sourcePublishedAt ? ` — published ${item.sourcePublishedAt.toISOString().slice(0, 10)} UTC` : ''}\n${item.sourceUrl}${note ? `\n${researchNoteLabel(item)}: ${note}` : ''}`;
  });
  if (items.length > 10)
    rows.push(
      `More: /research --page ${command.page + 1}${command.query ? ` ${command.query}` : ''}`,
    );
  if (!full)
    rows.push(
      'View a saved item: /research view <number>. Links are user-supplied; content has not been fetched.',
    );
  return rows.join('\n\n');
}
