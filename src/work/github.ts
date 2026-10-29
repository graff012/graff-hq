import { Injectable } from '@nestjs/common';
import { AppConfig } from '../config/config.js';
import {
  WorkHttp,
  records,
  snapshot,
  sourceFailure,
  workItem,
  clean,
} from './http.js';
import type { WorkSnapshot } from './types.js';

@Injectable()
export class GitHubWorkSource {
  constructor(
    private readonly config: AppConfig,
    private readonly http: WorkHttp,
  ) {}
  get configured(): boolean {
    return (
      !!this.config.values.GITHUB_TOKEN &&
      this.config.values.GITHUB_REPOSITORIES.length > 0
    );
  }
  async collect(): Promise<WorkSnapshot> {
    if (!this.configured)
      return snapshot(
        'github',
        'setup_needed',
        [],
        'Select repositories and configure a GitHub token with read access.',
      );
    const results = await Promise.all(
      this.config.values.GITHUB_REPOSITORIES.map(async (repo) => {
        const [owner, name] = repo.split('/');
        const url = new URL(
          `https://api.github.com/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(name!)}/issues`,
        );
        url.search = new URLSearchParams({
          state: 'open',
          per_page: '5',
          sort: 'updated',
          direction: 'desc',
          ...(this.config.values.GITHUB_USERNAME
            ? { assignee: this.config.values.GITHUB_USERNAME }
            : {}),
        }).toString();
        try {
          const response = await this.http.json(url, {
            headers: {
              Authorization: `Bearer ${this.config.values.GITHUB_TOKEN}`,
              Accept: 'application/vnd.github+json',
              'X-GitHub-Api-Version': '2026-03-10',
              'User-Agent': 'GRAFF-HQ/0.3',
            },
          });
          if (!Array.isArray(response))
            throw new Error('INVALID_GITHUB_RESPONSE');
          const data = records(response);
          const items = data
            .filter(
              (row) =>
                Number.isSafeInteger(row.number) && Number(row.number) > 0,
            )
            .map((row) => {
              const kind = row.pull_request ? 'PR' : 'issue';
              return workItem(
                'github',
                `${repo}:${row.number}`,
                row.title,
                `${repo} ${kind} #${row.number}${this.config.values.GITHUB_USERNAME ? `; assigned to ${this.config.values.GITHUB_USERNAME}` : ''}`,
                clean(row.updated_at, 40),
                `https://github.com/${repo}/${kind === 'PR' ? 'pull' : 'issues'}/${row.number}`,
              );
            });
          return snapshot('github', 'ready', items, '', data.length === 5);
        } catch (error) {
          return sourceFailure('github', error);
        }
      }),
    );
    const success = results.some((result) => result.status === 'ready');
    const failed = results.filter((result) => result.status !== 'ready');
    return snapshot(
      'github',
      failed.length ? (success ? 'partial' : failed[0]!.status) : 'ready',
      results.flatMap((result) => result.items),
      failed.length
        ? `${failed.length} repositories could not be read. ${failed[0]!.message}`
        : 'Up to five recently updated open issues/PRs per selected repository; bodies are not included.',
      results.some((result) => result.truncated),
    );
  }
}
