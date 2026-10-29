import { Injectable } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath } from 'node:fs/promises';
import { basename } from 'node:path';
import { AppConfig } from '../config/config.js';
import { clean, snapshot, workItem } from './http.js';
import type { WorkSnapshot } from './types.js';

const execute = promisify(execFile);
@Injectable()
export class LocalWorkSource {
  constructor(private readonly config: AppConfig) {}
  get configured(): boolean {
    return this.config.values.WORK_LOCAL_REPOS.length > 0;
  }

  private async git(path: string, args: string[]): Promise<string> {
    const result = await execute(
      'git',
      [
        '--no-pager',
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'log.showSignature=false',
        '-C',
        path,
        ...args,
      ],
      {
        timeout: this.config.values.WORK_REQUEST_TIMEOUT_MS,
        maxBuffer: 256 * 1024,
        env: {
          PATH: process.env.PATH,
          LANG: 'C.UTF-8',
          GIT_TERMINAL_PROMPT: '0',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_NO_LAZY_FETCH: '1',
        },
      },
    );
    return result.stdout;
  }
  async collect(): Promise<WorkSnapshot> {
    if (!this.configured)
      return snapshot(
        'local',
        'setup_needed',
        [],
        'Select local repositories in WORK_LOCAL_REPOS.',
      );
    let failures = 0;
    const items = await Promise.all(
      this.config.values.WORK_LOCAL_REPOS.map(async (configured) => {
        try {
          const path = await realpath(configured);
          const root = await this.git(path, ['rev-parse', '--show-toplevel']);
          if ((await realpath(root.trim())) !== path)
            throw new Error('REPOSITORY_ROOT_REQUIRED');
          const raw = await this.git(path, [
            'status',
            '--porcelain=v1',
            '--branch',
            '-z',
            '--ignore-submodules=all',
          ]);
          const entries = raw.split('\0').filter(Boolean);
          const branch = entries[0]?.startsWith('## ')
            ? clean(entries.shift()!.slice(3), 100)
            : 'unknown branch';
          let changed = 0,
            staged = 0,
            untracked = 0;
          for (let index = 0; index < entries.length; index++) {
            const state = entries[index]!.slice(0, 2);
            changed++;
            if (state === '??') untracked++;
            else if (state[0] !== ' ') staged++;
            if (/[RC]/.test(state)) index++;
          }
          let recent = '';
          try {
            recent = clean(
              await this.git(path, ['log', '-3', '--format=%h %s']),
              200,
            );
          } catch {
            /* An unborn repository has a valid status but no commit history. */
          }
          return workItem(
            'local',
            path,
            basename(path),
            `${branch}; ${changed} changed entries, ${staged} staged, ${untracked} untracked${recent ? `; recent commits: ${recent}` : ''}`,
          );
        } catch {
          failures++;
          return null;
        }
      }),
    );
    return snapshot(
      'local',
      failures ? (items.some(Boolean) ? 'partial' : 'unavailable') : 'ready',
      items.filter((item) => item !== null),
      failures
        ? `${failures} selected repositories could not be read. Check their root paths and permissions.`
        : 'Local Git metadata only; file contents are not collected.',
    );
  }
}
