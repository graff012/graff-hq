import type { CareerPreference } from '../generated/prisma/client.js';
import { clean, object } from '../work/http.js';

export type MatchPreferences = Pick<
  CareerPreference,
  'roles' | 'skills' | 'remote'
>;
export interface VacancyMatch {
  points: number;
  possible: number;
  evidence: string[];
  absent: string[];
}

/** Match literal preference phrases at word boundaries; this is not an AI assessment. */
function includesPhrase(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}_])${escaped}(?=$|[^\\p{L}\\p{N}_])`,
    'iu',
  ).test(text);
}

function preview(value: unknown): string {
  return typeof value === 'string'
    ? clean(value.replace(/<[^>]{0,300}>/g, ' '), 4000)
    : '';
}

export function scoreVacancy(
  pref: MatchPreferences,
  row: Record<string, unknown>,
): VacancyMatch | null {
  const possible =
    (pref.roles.length ? 1 : 0) + pref.skills.length + (pref.remote ? 1 : 0);
  if (!possible) return null;
  const title = preview(row.name);
  const snippet = object(row.snippet);
  const evidenceText = `${title} ${preview(snippet.requirement)} ${preview(snippet.responsibility)}`;
  const evidence: string[] = [];
  const absent: string[] = [];
  let points = 0;
  if (pref.roles.length) {
    const matchedRole = pref.roles.find((role) => includesPhrase(title, role));
    if (matchedRole) {
      points++;
      evidence.push(`role: ${matchedRole}`);
    } else absent.push('preferred role in title');
  }
  for (const skill of pref.skills) {
    if (includesPhrase(evidenceText, skill)) {
      points++;
      evidence.push(`skill: ${skill}`);
    } else absent.push(skill);
  }
  if (pref.remote) {
    if (object(row.schedule).id === 'remote') {
      points++;
      evidence.push('remote schedule');
    } else absent.push('remote schedule');
  }
  return { points, possible, evidence, absent };
}
