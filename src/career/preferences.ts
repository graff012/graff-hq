import { Injectable } from '@nestjs/common';
import { Authorization } from '../auth/auth.js';
import { UserError } from '../common/errors.js';
import type { CareerPreference, Prisma } from '../generated/prisma/client.js';

const help =
  'Use /career to view preferences, /career roles <role, role>, /career skills <skill, skill>, /career area <HH ID|all>, /career remote <preferred|any>, or /career clear <roles|skills|area|remote|all>.';

function list(value: string): string[] {
  const items = value
    .split(',')
    .map((part) => part.trim().replace(/\s+/g, ' '));
  if (
    !value ||
    items.length > 10 ||
    items.some(
      (item) =>
        !item ||
        item.length > 80 ||
        [...item].some((c) => c.codePointAt(0)! < 32),
    )
  )
    throw new UserError(
      'CAREER_PREFERENCES',
      'Enter up to ten nonempty comma-separated items, each at most 80 characters.',
    );
  if (
    new Set(items.map((item) => item.toLocaleLowerCase('en'))).size !==
    items.length
  )
    throw new UserError(
      'CAREER_PREFERENCES',
      'Each item should appear only once.',
    );
  return items;
}

export function showPreferences(pref: CareerPreference | null): string {
  return [
    'Your private career preferences:',
    `Roles: ${pref?.roles.length ? pref.roles.join(', ') : 'not set'}`,
    `Skills: ${pref?.skills.length ? pref.skills.join(', ') : 'not set'}`,
    `Area: ${pref?.areaId === 'all' ? 'all areas' : pref?.areaId ? `HH area ${pref.areaId}` : 'not set (job search defaults to Uzbekistan)'}`,
    `Remote: ${pref?.remote ? 'preferred' : 'no preference'}`,
    'Use /career roles, skills, area, remote or clear to update them.',
  ].join('\n');
}

@Injectable()
export class CareerPreferenceService {
  constructor(private readonly auth: Authorization) {}

  async execute(
    tx: Prisma.TransactionClient,
    ownerId: string,
    input: string,
  ): Promise<string> {
    await this.auth.requireOwner(tx, ownerId);
    if (!input.trim())
      return showPreferences(
        await tx.careerPreference.findUnique({ where: { ownerId } }),
      );
    if (input.length > 1000) throw new UserError('CAREER_PREFERENCES', help);
    const match = /^(roles|skills|area|remote|clear)\s+([\s\S]+)$/i.exec(
      input.trim(),
    );
    if (!match) throw new UserError('CAREER_PREFERENCES', help);
    const key = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    const data: Partial<
      Pick<CareerPreference, 'roles' | 'skills' | 'areaId' | 'remote'>
    > = {};
    if (key === 'roles') data.roles = list(value);
    else if (key === 'skills') data.skills = list(value);
    else if (key === 'area') {
      if (value !== 'all' && !/^[1-9]\d{0,5}$/.test(value))
        throw new UserError(
          'CAREER_PREFERENCES',
          'Use /career area <HH area ID> or /career area all.',
        );
      data.areaId = value;
    } else if (key === 'remote') {
      if (!['preferred', 'any'].includes(value.toLowerCase()))
        throw new UserError(
          'CAREER_PREFERENCES',
          'Use /career remote preferred or /career remote any.',
        );
      data.remote = value.toLowerCase() === 'preferred';
    } else {
      const clear = value.toLowerCase();
      if (!['roles', 'skills', 'area', 'remote', 'all'].includes(clear))
        throw new UserError('CAREER_PREFERENCES', help);
      if (clear === 'all' || clear === 'roles') data.roles = [];
      if (clear === 'all' || clear === 'skills') data.skills = [];
      if (clear === 'all' || clear === 'area') data.areaId = null;
      if (clear === 'all' || clear === 'remote') data.remote = false;
    }
    const pref = await tx.careerPreference.upsert({
      where: { ownerId },
      create: { owner: { connect: { id: ownerId } }, ...data },
      update: data,
    });
    return `Saved.\n${showPreferences(pref)}`;
  }
}
