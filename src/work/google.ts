import { Injectable } from '@nestjs/common';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { DateTime } from 'luxon';
import { AppConfig } from '../config/config.js';
import {
  SourceError,
  WorkHttp,
  clean,
  object,
  records,
  snapshot,
  sourceFailure,
  workItem,
} from './http.js';
import type { WorkSnapshot } from './types.js';

import { GOOGLE_SCOPES, openGoogleCredentials } from './google-auth.js';
const credentialSchema = z.object({
  refreshToken: z.string().min(1),
  scopes: z.array(z.string()),
});

@Injectable()
export class GoogleWorkSource {
  private access?: { token: string; until: number; fileStamp: number };
  private refreshing?: Promise<string>;
  constructor(
    private readonly config: AppConfig,
    private readonly http: WorkHttp,
  ) {}

  async configured(
    source: 'gmail' | 'gmailRead' | 'calendar',
  ): Promise<boolean> {
    if (
      !this.config.values.GOOGLE_CLIENT_ID ||
      !this.config.values.GOOGLE_CLIENT_SECRET ||
      !this.config.values.GOOGLE_TOKEN_KEY
    )
      return false;
    try {
      const credentials = await this.credentials();
      if (source === 'gmail')
        return (
          credentials.scopes.includes(GOOGLE_SCOPES.gmail) ||
          credentials.scopes.includes(GOOGLE_SCOPES.gmailRead)
        );
      return credentials.scopes.includes(GOOGLE_SCOPES[source]);
    } catch {
      return false;
    }
  }
  private async credentials(): Promise<
    z.infer<typeof credentialSchema> & { fileStamp: number }
  > {
    const path = resolve(this.config.values.GOOGLE_CREDENTIALS_PATH);
    const info = await stat(path);
    if (info.size > 65536 || (info.mode & 0o077) !== 0)
      throw new SourceError(
        'setup_needed',
        'Google credential storage must be private to your account.',
      );
    return {
      ...credentialSchema.parse(
        openGoogleCredentials(
          await readFile(path, 'utf8'),
          this.config.values.GOOGLE_TOKEN_KEY,
        ),
      ),
      fileStamp: info.mtimeMs,
    };
  }
  private async token(
    source: 'gmail' | 'gmailRead' | 'calendar',
  ): Promise<string> {
    if (!(await this.configured(source)))
      throw new SourceError(
        'setup_needed',
        'Complete the local Google sign-in setup.',
      );
    const credentials = await this.credentials();
    if (
      this.access &&
      this.access.until > Date.now() &&
      this.access.fileStamp === credentials.fileStamp
    )
      return this.access.token;
    if (!this.refreshing) {
      this.refreshing = (async () => {
        const response = object(
          await this.http
            .json('https://oauth2.googleapis.com/token', {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({
                client_id: this.config.values.GOOGLE_CLIENT_ID,
                client_secret: this.config.values.GOOGLE_CLIENT_SECRET,
                refresh_token: credentials.refreshToken,
                grant_type: 'refresh_token',
              }),
            })
            .catch((error: unknown) => {
              if (
                error instanceof SourceError &&
                (error.status === 'unauthorized' || error.httpStatus === 400)
              )
                throw new SourceError(
                  'unauthorized',
                  'Google authorization expired or was rejected. Run the local sign-in setup again.',
                );
              throw error;
            }),
        );
        if (
          typeof response.access_token !== 'string' ||
          typeof response.expires_in !== 'number' ||
          !Number.isFinite(response.expires_in) ||
          response.expires_in <= 0
        )
          throw new SourceError(
            'unauthorized',
            'Google authorization expired or was rejected. Sign in again.',
          );
        this.access = {
          token: response.access_token,
          until: Date.now() + Math.max(1, response.expires_in - 60) * 1000,
          fileStamp: credentials.fileStamp,
        };
        return response.access_token;
      })();
    }
    try {
      return await this.refreshing;
    } finally {
      this.refreshing = undefined;
    }
  }

  async gmailMessages(
    query: string,
    maxResults: number,
  ): Promise<Record<string, unknown>[]> {
    if (!(await this.configured('gmailRead')))
      throw new SourceError(
        'setup_needed',
        'Gmail read access is not authorized. Run pnpm google:connect and grant mailbox read access.',
      );
    const token = await this.token('gmailRead');
    const headers = { Authorization: `Bearer ${token}` };
    const listUrl = new URL(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages',
    );
    listUrl.searchParams.set('q', query);
    listUrl.searchParams.set(
      'maxResults',
      String(Math.min(50, Math.max(1, maxResults))),
    );
    listUrl.searchParams.set('fields', 'messages(id)');
    const listing = object(await this.http.json(listUrl, { headers }));
    const ids = records(listing.messages)
      .map((message) => message.id)
      .filter(
        (id): id is string =>
          typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id),
      )
      .slice(0, maxResults);
    return Promise.all(
      ids.map(async (id) => {
        const endpoint = new URL(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}`,
        );
        endpoint.searchParams.set('format', 'full');
        endpoint.searchParams.set('fields', 'id,internalDate,payload');
        return object(await this.http.json(endpoint, { headers }));
      }),
    );
  }

  async gmail(): Promise<WorkSnapshot> {
    if (!(await this.configured('gmail')))
      return snapshot(
        'gmail',
        'setup_needed',
        [],
        'Authorize Gmail metadata access using the local Google sign-in script.',
      );
    try {
      const token = await this.token('gmail');
      const url = new URL(
        'https://gmail.googleapis.com/gmail/v1/users/me/messages',
      );
      url.searchParams.append('labelIds', 'INBOX');
      url.searchParams.append('labelIds', 'UNREAD');
      url.searchParams.set('maxResults', '10');
      url.searchParams.set('fields', 'messages(id),nextPageToken');
      const headers = { Authorization: `Bearer ${token}` };
      const response = object(await this.http.json(url, { headers }));
      const messages = records(response.messages).slice(0, 10);
      let failures = 0;
      const items = await Promise.all(
        messages.map(async (message) => {
          if (
            typeof message.id !== 'string' ||
            !/^[a-zA-Z0-9_-]{1,128}$/.test(message.id)
          ) {
            failures++;
            return null;
          }
          try {
            const endpoint = new URL(
              `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(message.id)}`,
            );
            endpoint.searchParams.set('format', 'metadata');
            for (const name of ['Subject', 'From', 'Date'])
              endpoint.searchParams.append('metadataHeaders', name);
            endpoint.searchParams.set(
              'fields',
              'id,internalDate,payload(headers)',
            );
            const data = object(await this.http.json(endpoint, { headers }));
            const metadata = records(object(data.payload).headers);
            const header = (name: string) =>
              metadata.find(
                (item) =>
                  typeof item.name === 'string' &&
                  item.name.toLowerCase() === name,
              )?.value;
            const time = DateTime.fromMillis(Number(data.internalDate));
            return workItem(
              'gmail',
              message.id,
              header('subject') || '(No subject)',
              `Unread email; from ${clean(header('from'), 160) || 'unknown sender'}`,
              time.isValid ? time.toUTC().toISO() : null,
              `https://mail.google.com/mail/u/0/#all/${message.id}`,
            );
          } catch {
            failures++;
            return null;
          }
        }),
      );
      return snapshot(
        'gmail',
        failures ? 'partial' : 'ready',
        items.filter((item) => item !== null),
        failures
          ? 'Some unread email headers could not be read.'
          : 'Unread inbox headers only; email bodies and attachments are excluded.',
        !!response.nextPageToken,
      );
    } catch (error) {
      return sourceFailure('gmail', error);
    }
  }

  async calendar(): Promise<WorkSnapshot> {
    if (!(await this.configured('calendar')))
      return snapshot(
        'calendar',
        'setup_needed',
        [],
        'Authorize Calendar read access using the local Google sign-in script.',
      );
    try {
      const token = await this.token('calendar');
      const start = DateTime.now()
        .setZone(this.config.values.TZ)
        .startOf('day');
      const url = new URL(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.config.values.GOOGLE_CALENDAR_ID)}/events`,
      );
      url.search = new URLSearchParams({
        timeMin: start.toUTC().toISO()!,
        timeMax: start.plus({ days: 7 }).toUTC().toISO()!,
        maxResults: '20',
        singleEvents: 'true',
        orderBy: 'startTime',
        fields: 'items(id,summary,start,end,status,htmlLink),nextPageToken',
      }).toString();
      const response = object(
        await this.http.json(url, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      const items = records(response.items)
        .filter(
          (row) => row.status !== 'cancelled' && typeof row.id === 'string',
        )
        .slice(0, 20)
        .map((row) => {
          const begins = object(row.start),
            ends = object(row.end);
          let link: string | null = null;
          try {
            const parsed = new URL(String(row.htmlLink));
            if (
              parsed.protocol === 'https:' &&
              ['calendar.google.com', 'www.google.com'].includes(
                parsed.hostname,
              )
            )
              link = parsed.toString();
          } catch {
            /* Only verified Google links are displayed. */
          }
          return workItem(
            'calendar',
            String(row.id),
            row.summary || '(Untitled event)',
            `Calendar event${ends.dateTime || ends.date ? `; ends ${clean(ends.dateTime || ends.date, 40)}` : ''}`,
            begins.dateTime || begins.date,
            link,
          );
        });
      return snapshot(
        'calendar',
        'ready',
        items,
        'Events from today through the next seven days; descriptions and attendees are excluded.',
        !!response.nextPageToken,
      );
    } catch (error) {
      return sourceFailure('calendar', error);
    }
  }
}
