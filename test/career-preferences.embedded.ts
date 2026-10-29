import 'reflect-metadata';
import { Authorization } from '../src/auth/auth.js';
import { CareerPreferenceService } from '../src/career/preferences.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('private career preferences', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  let first: string;
  let second: string;
  const service = new CareerPreferenceService(
    new Authorization(
      makeConfig({ TELEGRAM_ALLOWED_USER_IDS: '123456789,999' }),
    ),
  );
  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });
  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
    first = (
      await embedded.db.user.create({ data: { telegramId: '123456789' } })
    ).id;
    second = (await embedded.db.user.create({ data: { telegramId: '999' } }))
      .id;
  });
  afterAll(async () => {
    await embedded.close();
  });
  function execute(owner: string, command: string) {
    return embedded.db.$transaction((tx) =>
      service.execute(tx, owner, command),
    );
  }
  test('persists only explicit preferences and keeps them isolated by owner', async () => {
    expect(await execute(first, '')).toContain('Roles: not set');
    await execute(first, 'roles Backend Engineer, Odoo Developer');
    await execute(first, 'skills TypeScript, PostgreSQL');
    await execute(first, 'area 97');
    await execute(first, 'remote preferred');
    expect(await execute(first, '')).toContain(
      'Backend Engineer, Odoo Developer',
    );
    expect(await execute(first, '')).toContain('Remote: preferred');
    const other = await execute(second, '');
    expect(other).toContain('Skills: not set');
    expect(other).not.toContain('TypeScript');
    expect(await embedded.db.careerPreference.count()).toBe(1);
  });
  test('validates updates and allows explicit clearing without touching other fields', async () => {
    await execute(first, 'roles Backend Engineer');
    await execute(first, 'skills Python, SQL');
    await expect(execute(first, 'skills Python, python')).rejects.toMatchObject(
      { code: 'CAREER_PREFERENCES' },
    );
    await expect(
      execute(first, 'area https://evil.example'),
    ).rejects.toMatchObject({ code: 'CAREER_PREFERENCES' });
    await execute(first, 'clear skills');
    const result = await execute(first, '');
    expect(result).toContain('Roles: Backend Engineer');
    expect(result).toContain('Skills: not set');
    await execute(first, 'clear all');
    expect(await execute(first, '')).toContain('Roles: not set');
  });
  test('rejects inactive owners before reading or writing settings', async () => {
    await embedded.db.user.update({
      where: { id: first },
      data: { active: false },
    });
    await expect(execute(first, 'roles Engineer')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(await embedded.db.careerPreference.count()).toBe(0);
  });
});
