import {
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { AppConfig } from '../config/config.js';
import { Database } from '../database/database.js';
import { Authorization } from '../auth/auth.js';
import { JsonLogger } from '../common/logger.js';
import type { Note } from '../generated/prisma/client.js';

type ExportResult = { created: number; unchanged: number; conflicts: number };

// Linux O_TMPFILE includes O_DIRECTORY. The unnamed inode is removed by the
// kernel on a crash unless it has already been atomically published.
const LINUX_O_TMPFILE = 0x400000 | constants.O_DIRECTORY;
const run = promisify(execFile);
const anchored = (directory: FileHandle, name: string): string =>
  `/proc/${process.pid}/fd/${directory.fd}/${name}`;

function isCode(error: unknown, code: string): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    'code' in error &&
    error.code === code
  );
}

function document(note: Note): string {
  const title = note.title.replace(/[\r\n]+/g, ' ');
  return [
    '---',
    `graff_note_id: ${JSON.stringify(note.id)}`,
    `graff_note_number: ${note.number}`,
    `created: ${JSON.stringify(note.createdAt.toISOString())}`,
    `title: ${JSON.stringify(title)}`,
    '---',
    '',
    `# ${title}`,
    '',
    note.content,
    '',
  ].join('\n');
}

async function existingMatches(
  path: string,
  expected: string,
): Promise<boolean> {
  let file;
  try {
    // A conflicting symlink is never followed, read, or replaced.
    file = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const info = await file.stat();
    if (!info.isFile() || info.size > 32768) return false;
    return (await file.readFile('utf8')) === expected;
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      ['ENOENT', 'ELOOP'].includes(String(error.code))
    )
      return false;
    throw error;
  } finally {
    await file?.close();
  }
}

async function exportOne(
  directory: FileHandle,
  note: Note,
): Promise<'created' | 'unchanged' | 'conflict'> {
  if (!/^[0-9a-f-]{36}$/i.test(note.id)) throw new Error('INVALID_NOTE_ID');
  const target = anchored(directory, `graff-note-${note.id}.md`);
  const contents = document(note);
  try {
    await lstat(target);
    return (await existingMatches(target, contents)) ? 'unchanged' : 'conflict';
  } catch (error) {
    if (!(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    ))
      throw error;
  }
  let file;
  try {
    // A filesystem that lacks O_TMPFILE fails closed: never fall back to a
    // named plaintext temporary file in a possibly synchronized vault.
    file = await open(
      `/proc/${process.pid}/fd/${directory.fd}`,
      LINUX_O_TMPFILE | constants.O_RDWR,
      0o600,
    );
    await file.writeFile(contents, 'utf8');
    await file.sync();
    try {
      // GNU ln -L uses linkat(AT_SYMLINK_FOLLOW), the Linux-supported way to
      // publish an unnamed O_TMPFILE inode via procfs. No shell is involved.
      // -T prevents treating a conflicting directory as a destination folder.
      await run(
        '/usr/bin/ln',
        ['-L', '-T', '--', `/proc/${process.pid}/fd/${file.fd}`, target],
        {
          timeout: 5000,
          maxBuffer: 4096,
          env: { LANG: 'C' },
        },
      );
      await directory.sync();
      return 'created';
    } catch {
      // The target could have been created concurrently. Never overwrite it.
      try {
        await lstat(target);
        return (await existingMatches(target, contents))
          ? 'unchanged'
          : 'conflict';
      } catch (error) {
        if (!isCode(error, 'ENOENT')) throw error;
        throw new Error('OBSIDIAN_PUBLISH_UNAVAILABLE', { cause: error });
      }
    }
  } finally {
    await file?.close();
  }
}

@Injectable()
export class ObsidianExporter
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly stop = new AbortController();
  private loop?: Promise<void>;

  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly logger: JsonLogger,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.values.OBSIDIAN_VAULT_PATH) this.loop = this.run();
  }

  async reconcile(): Promise<ExportResult> {
    const totals: ExportResult = { created: 0, unchanged: 0, conflicts: 0 };
    const selectedVault = this.config.values.OBSIDIAN_VAULT_PATH;
    const telegramId = this.config.workOwnerTelegramId;
    if (!selectedVault || !telegramId || !this.auth.permits(telegramId))
      return totals;
    // Strip a trailing slash before O_NOFOLLOW; otherwise the kernel can
    // traverse a symlink despite that flag's final-component protection.
    const vault = resolve(selectedVault);
    const owner = await this.db.user.findUnique({ where: { telegramId } });
    if (!owner?.active) return totals;
    await this.auth.requireOwner(this.db, owner.id);
    if (process.platform !== 'linux')
      throw new Error('OBSIDIAN_PLATFORM_UNSUPPORTED');
    const root = await open(
      vault,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    let directory: FileHandle | undefined;
    try {
      const configured = await lstat(vault);
      const opened = await root.stat();
      if (
        !configured.isDirectory() ||
        configured.isSymbolicLink() ||
        configured.dev !== opened.dev ||
        configured.ino !== opened.ino
      )
        throw new Error('OBSIDIAN_VAULT_INVALID');
      const managedPath = anchored(root, 'GRAFF HQ');
      try {
        await mkdir(managedPath, { mode: 0o700 });
      } catch (error) {
        if (!isCode(error, 'EEXIST')) throw error;
      }
      try {
        directory = await open(
          managedPath,
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
        );
      } catch (error) {
        if (isCode(error, 'ELOOP') || isCode(error, 'ENOTDIR'))
          throw new Error('OBSIDIAN_DIRECTORY_INVALID', { cause: error });
        throw error;
      }
      let cursor: string | undefined;
      do {
        await this.auth.requireOwner(this.db, owner.id);
        const notes = await this.db.note.findMany({
          where: { ownerId: owner.id },
          orderBy: { id: 'asc' },
          take: 100,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        for (const note of notes) {
          if (this.stop.signal.aborted) return totals;
          const result = await exportOne(directory, note);
          if (result === 'created') totals.created++;
          else if (result === 'unchanged') totals.unchanged++;
          else totals.conflicts++;
        }
        cursor = notes.length === 100 ? notes[notes.length - 1]!.id : undefined;
      } while (cursor && !this.stop.signal.aborted);
      return totals;
    } finally {
      await directory?.close();
      await root.close();
    }
  }

  private async run(): Promise<void> {
    while (!this.stop.signal.aborted) {
      try {
        const result = await this.reconcile();
        if (result.created || result.conflicts)
          this.logger.log('obsidian_export', result);
      } catch (error) {
        this.logger.diagnostic('obsidian_export_failed', error);
      }
      await delay(60000, undefined, { signal: this.stop.signal }).catch(
        () => undefined,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stop.abort();
    await this.loop;
  }
}
