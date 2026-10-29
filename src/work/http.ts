import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AppConfig } from '../config/config.js';
import type { WorkItem, WorkSnapshot, WorkSource } from './types.js';

export class SourceError extends Error {
  constructor(
    readonly status: WorkSnapshot['status'],
    readonly publicMessage: string,
    readonly httpStatus?: number,
  ) {
    super('WORK_SOURCE_ERROR');
  }
}

export function clean(value: unknown, max = 200): string {
  if (typeof value !== 'string') return '';
  const normalized = [...value]
    .filter((char) => {
      const n = char.codePointAt(0)!;
      return (
        (n >= 32 || ['\n', '\r', '\t'].includes(char)) &&
        !(n >= 0xd800 && n <= 0xdfff)
      );
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return [...normalized].slice(0, max).join('');
}
export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
export function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (row): row is Record<string, unknown> =>
          !!row && typeof row === 'object' && !Array.isArray(row),
      )
    : [];
}
export function workItem(
  source: WorkItem['source'],
  key: string,
  title: unknown,
  details: unknown,
  when: unknown = null,
  url: string | null = null,
): WorkItem {
  return {
    id: `${source}-${createHash('sha256').update(key).digest('hex').slice(0, 16)}`,
    source,
    title: clean(title) || '(Untitled)',
    details: clean(details, 300),
    when: typeof when === 'string' ? clean(when, 50) || null : null,
    whenLabel: when
      ? (
          {
            local: null,
            github: 'updated',
            odoo: 'due',
            gmail: 'received',
            calendar: 'starts',
            tasks: 'due',
            reminders: 'scheduled',
          } as const
        )[source]
      : null,
    url,
  };
}
export function snapshot(
  source: WorkSource,
  status: WorkSnapshot['status'],
  items: WorkItem[] = [],
  message = '',
  truncated = false,
): WorkSnapshot {
  return {
    source,
    status,
    items,
    message,
    truncated,
    fetchedAt: new Date().toISOString(),
  };
}
export function sourceFailure(
  source: WorkSource,
  error: unknown,
): WorkSnapshot {
  return error instanceof SourceError
    ? snapshot(source, error.status, [], error.publicMessage)
    : snapshot(
        source,
        'unavailable',
        [],
        'The source could not be read. Check connectivity and configuration.',
      );
}

@Injectable()
export class WorkHttp {
  constructor(private readonly config: AppConfig) {}
  async json(url: string | URL, options: RequestInit = {}): Promise<unknown> {
    let response: Response;
    const abort = AbortSignal.timeout(
      this.config.values.WORK_REQUEST_TIMEOUT_MS,
    );
    try {
      response = await fetch(url, {
        ...options,
        redirect: 'error',
        signal: abort,
      });
    } catch {
      throw new SourceError('unavailable', 'Connection failed or timed out.');
    }
    if (
      response.status === 401 ||
      (response.status === 403 &&
        response.headers.get('x-ratelimit-remaining') !== '0')
    ) {
      await response.body?.cancel();
      throw new SourceError(
        'unauthorized',
        'Authentication or read permission was rejected.',
      );
    }
    if (
      response.status === 429 ||
      (response.status === 403 &&
        response.headers.get('x-ratelimit-remaining') === '0')
    ) {
      await response.body?.cancel();
      throw new SourceError(
        'rate_limited',
        'The provider rate limit has been reached. Try again later.',
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new SourceError(
        'unavailable',
        `The provider returned HTTP ${response.status}.`,
        response.status,
      );
    }
    if (!response.body)
      throw new SourceError(
        'unavailable',
        'The source returned an empty response.',
      );
    const reader = response.body.getReader();
    let size = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 1024 * 1024) {
          await reader.cancel();
          throw new SourceError(
            'unavailable',
            'The response exceeded the safe snapshot size.',
          );
        }
        chunks.push(part.value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } catch (error) {
      if (error instanceof SourceError) throw error;
      throw new SourceError(
        'unavailable',
        'The source response could not be read.',
      );
    } finally {
      reader.releaseLock();
    }
  }
}
