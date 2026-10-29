import 'reflect-metadata';
import {
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Authorization } from '../src/auth/auth.js';
import { JsonLogger } from '../src/common/logger.js';
import { ObsidianExporter } from '../src/notes/obsidian.js';
import type { Database } from '../src/database/database.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('local Obsidian note export', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  let vault: string;
  let noteId: string;
  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });
  beforeEach(async () => {
    vault = await mkdtemp(join(tmpdir(), 'graff-vault-'));
    await embedded.db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
    const owner = await embedded.db.user.create({
      data: { telegramId: '123456789' },
    });
    const other = await embedded.db.user.create({
      data: { telegramId: '999' },
    });
    const note = await embedded.db.note.create({
      data: {
        ownerId: owner.id,
        number: 1,
        title: 'My note',
        content: 'Private **note**',
        sourceKey: 'note-1',
      },
    });
    noteId = note.id;
    await embedded.db.note.create({
      data: {
        ownerId: other.id,
        number: 1,
        title: 'Other owner',
        content: 'Must not export',
        sourceKey: 'note-2',
      },
    });
  });
  afterEach(async () => {
    await rm(vault, { recursive: true, force: true });
  });
  afterAll(async () => {
    await embedded.close();
  });

  function exporter(path = vault) {
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789,999',
      WORK_OWNER_TELEGRAM_ID: '123456789',
      OBSIDIAN_VAULT_PATH: path,
    });
    return new ObsidianExporter(
      config,
      embedded.db,
      new Authorization(config),
      new JsonLogger(),
    );
  }

  test('exports only the selected owner and is idempotent across reconciling', async () => {
    const service = exporter();
    expect(await service.reconcile()).toEqual({
      created: 1,
      unchanged: 0,
      conflicts: 0,
    });
    expect(await service.reconcile()).toEqual({
      created: 0,
      unchanged: 1,
      conflicts: 0,
    });
    const directory = join(vault, 'GRAFF HQ');
    expect(await readdir(directory)).toEqual([`graff-note-${noteId}.md`]);
    const text = await readFile(
      join(directory, `graff-note-${noteId}.md`),
      'utf8',
    );
    expect(text).toContain('Private **note**');
    expect(text).not.toContain('Must not export');
  });

  test('preserves edited notes and reports a conflict', async () => {
    const service = exporter();
    await service.reconcile();
    const path = join(vault, 'GRAFF HQ', `graff-note-${noteId}.md`);
    await writeFile(path, 'My edited Obsidian note');
    expect(await service.reconcile()).toEqual({
      created: 0,
      unchanged: 0,
      conflicts: 1,
    });
    expect(await readFile(path, 'utf8')).toBe('My edited Obsidian note');
  });

  test('refuses a symlinked managed directory and does not write outside the vault', async () => {
    const external = await mkdtemp(join(tmpdir(), 'graff-external-'));
    try {
      await symlink(external, join(vault, 'GRAFF HQ'));
      await expect(exporter().reconcile()).rejects.toThrow(
        'OBSIDIAN_DIRECTORY_INVALID',
      );
      expect(await readdir(external)).toEqual([]);
    } finally {
      await rm(external, { recursive: true, force: true });
    }
  });

  test('rejects a configured vault symlink even with a trailing slash', async () => {
    const external = await mkdtemp(join(tmpdir(), 'graff-external-'));
    try {
      const path = join(vault, 'selected-vault');
      await symlink(external, path);
      await expect(exporter(`${path}/`).reconcile()).rejects.toThrow();
      expect(await readdir(external)).toEqual([]);
    } finally {
      await rm(external, { recursive: true, force: true });
    }
  });

  test('a directory swapped for a symlink during export cannot redirect notes', async () => {
    const external = await mkdtemp(join(tmpdir(), 'graff-external-'));
    try {
      const config = makeConfig({
        TELEGRAM_ALLOWED_USER_IDS: '123456789,999',
        WORK_OWNER_TELEGRAM_ID: '123456789',
        OBSIDIAN_VAULT_PATH: vault,
      });
      const original = embedded.db.note.findMany.bind(embedded.db.note);
      const db = new Proxy(embedded.db, {
        get(target, property) {
          if (property === 'note')
            return new Proxy(target.note, {
              get(delegate, key) {
                if (key === 'findMany')
                  return async (...args: Parameters<typeof original>) => {
                    await rename(join(vault, 'GRAFF HQ'), join(vault, 'moved'));
                    await symlink(external, join(vault, 'GRAFF HQ'));
                    return original(...args);
                  };
                return Reflect.get(delegate, key);
              },
            });
          const value: unknown = Reflect.get(target, property);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }) as Database;
      const service = new ObsidianExporter(
        config,
        db,
        new Authorization(config),
        new JsonLogger(),
      );
      expect((await service.reconcile()).created).toBe(1);
      expect(await readdir(external)).toEqual([]);
      expect(await readdir(join(vault, 'moved'))).toEqual([
        `graff-note-${noteId}.md`,
      ]);
    } finally {
      await rm(external, { recursive: true, force: true });
    }
  });

  test('treats a symlink at a note path as a conflict without changing its target', async () => {
    const service = exporter();
    await service.reconcile();
    const target = join(vault, 'GRAFF HQ', `graff-note-${noteId}.md`);
    const outside = join(vault, 'unrelated.txt');
    await writeFile(outside, 'Keep this file');
    await rm(target);
    await symlink(outside, target);
    expect((await service.reconcile()).conflicts).toBe(1);
    expect(await readFile(outside, 'utf8')).toBe('Keep this file');
  });

  test('does not export when the owner is inactive', async () => {
    await embedded.db.user.update({
      where: { telegramId: '123456789' },
      data: { active: false },
    });
    expect(await exporter().reconcile()).toEqual({
      created: 0,
      unchanged: 0,
      conflicts: 0,
    });
    expect(await readdir(vault)).toEqual([]);
  });
});
