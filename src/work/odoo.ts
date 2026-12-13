import { Injectable } from '@nestjs/common';
import { AppConfig, type OdooInstance } from '../config/config.js';
import {
  WorkHttp,
  SourceError,
  clean,
  object,
  records,
  snapshot,
  sourceFailure,
  workItem,
} from './http.js';
import type { WorkSnapshot } from './types.js';
import { DateTime } from 'luxon';

function odooRecords(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value))
    throw new SourceError(
      'unavailable',
      'Odoo returned an unexpected read response. Check API availability and permissions.',
    );
  return records(value);
}

function odooTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value))
    return DateTime.fromISO(value).isValid ? value : null;
  const parsed = DateTime.fromSQL(value, { zone: 'utc' });
  return parsed.isValid ? parsed.toUTC().toISO() : null;
}

@Injectable()
export class OdooWorkSource {
  constructor(
    private readonly config: AppConfig,
    private readonly http: WorkHttp,
  ) {}
  private get instances(): readonly OdooInstance[] {
    return this.config.odooInstances.filter((instance) => {
      const assignee = instance.assigneeId || instance.userId;
      return (
        !!instance.url &&
        !!instance.database &&
        !!instance.apiKey &&
        assignee > 0 &&
        (instance.api === 'json2' || instance.userId > 0)
      );
    });
  }
  get configured(): boolean {
    return this.instances.length > 0;
  }
  get configuredCount(): number {
    return this.instances.length;
  }
  private endpoint(instance: OdooInstance, route: string): URL {
    return new URL(`${instance.url.replace(/\/$/, '')}/${route}`);
  }
  private async read(
    instance: OdooInstance,
    model: 'project.task' | 'mail.activity',
    domain: unknown[],
    fields: string[],
  ): Promise<Record<string, unknown>[]> {
    if (instance.api === 'json2')
      return odooRecords(
        await this.http.json(
          this.endpoint(instance, `json/2/${model}/search_read`),
          {
            method: 'POST',
            headers: {
              Authorization: `bearer ${instance.apiKey}`,
              'X-Odoo-Database': instance.database,
              'Content-Type': 'application/json',
              'User-Agent': 'GRAFF-HQ/0.3',
            },
            body: JSON.stringify({
              domain,
              fields,
              limit: 10,
              order:
                model === 'mail.activity'
                  ? 'date_deadline asc'
                  : 'write_date desc',
              context: { lang: 'en_US' },
            }),
          },
        ),
      );
    const response = object(
      await this.http.json(this.endpoint(instance, 'jsonrpc'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'call',
          id: 1,
          params: {
            service: 'object',
            method: 'execute_kw',
            args: [
              instance.database,
              instance.userId,
              instance.apiKey,
              model,
              'search_read',
              [domain],
              {
                fields,
                limit: 10,
                order:
                  model === 'mail.activity'
                    ? 'date_deadline asc'
                    : 'write_date desc',
              },
            ],
          },
        }),
      }),
    );
    if (response.error)
      throw new SourceError(
        'unavailable',
        'Odoo rejected the read request. Check API access, user ID and model permissions.',
      );
    return odooRecords(response.result);
  }
  private link(instance: OdooInstance, model: string, id: number): string {
    const url = this.endpoint(instance, 'web');
    url.hash = new URLSearchParams({
      model,
      id: String(id),
      view_type: 'form',
    }).toString();
    return url.toString();
  }
  private async collectInstance(
    instance: OdooInstance,
    showName: boolean,
  ): Promise<WorkSnapshot> {
    const assignee = instance.assigneeId || instance.userId;
    const prefix = showName ? `${instance.name}: ` : '';
    const results = await Promise.all(
      (['project.task', 'mail.activity'] as const).map(async (model) => {
        try {
          const rows =
            model === 'project.task'
              ? await this.read(
                  instance,
                  model,
                  [
                    ['user_ids', 'in', [assignee]],
                    ['active', '=', true],
                    ...(instance.api === 'json2'
                      ? [['state', 'not in', ['1_done', '1_canceled']]]
                      : []),
                  ],
                  [
                    'id',
                    'name',
                    'date_deadline',
                    'stage_id',
                    ...(instance.api === 'json2' ? ['state'] : []),
                  ],
                )
              : await this.read(
                  instance,
                  model,
                  [['user_id', '=', assignee]],
                  [
                    'id',
                    'summary',
                    'date_deadline',
                    'res_model',
                    'res_id',
                    'activity_type_id',
                  ],
                );
          const items = rows
            .filter((row) => Number.isSafeInteger(row.id) && Number(row.id) > 0)
            .map((row) => {
              const stage = Array.isArray(row.stage_id)
                ? clean(row.stage_id[1])
                : '';
              const activity = Array.isArray(row.activity_type_id)
                ? clean(row.activity_type_id[1])
                : '';
              const targetModel =
                model === 'mail.activity' && typeof row.res_model === 'string'
                  ? row.res_model
                  : model;
              const targetId =
                model === 'mail.activity' &&
                Number.isSafeInteger(row.res_id) &&
                Number(row.res_id) > 0
                  ? Number(row.res_id)
                  : Number(row.id);
              return workItem(
                'odoo',
                `${instance.name}:${model}:${row.id}`,
                row.name || row.summary || activity || 'Assigned activity',
                `${prefix}${model === 'project.task' ? 'Assigned project task' : 'Assigned activity'}${stage ? `; ${stage}` : ''}`,
                odooTime(row.date_deadline),
                this.link(instance, targetModel, targetId),
              );
            });
          return snapshot('odoo', 'ready', items, '', rows.length === 10);
        } catch (error) {
          return sourceFailure('odoo', error);
        }
      }),
    );
    const failed = results.filter((result) => result.status !== 'ready');
    return snapshot(
      'odoo',
      failed.length
        ? failed.length === results.length
          ? failed[0]!.status
          : 'partial'
        : 'ready',
      results.flatMap((result) => result.items),
      failed.length
        ? `Some assigned task/activity reads were unavailable. ${failed[0]!.message}`
        : '',
      results.some((result) => result.truncated),
    );
  }
  async collect(): Promise<WorkSnapshot> {
    const instances = this.instances;
    if (!instances.length)
      return snapshot(
        'odoo',
        'setup_needed',
        [],
        'Configure at least one Odoo server, database, user ID and API key.',
      );
    const showName = instances.length > 1;
    const results = await Promise.all(
      instances.map(async (instance) => ({
        name: instance.name,
        snapshot: await this.collectInstance(instance, showName),
      })),
    );
    const failed = results.filter(
      (result) => result.snapshot.status !== 'ready',
    );
    return snapshot(
      'odoo',
      failed.length
        ? failed.length === results.length
          ? failed[0]!.snapshot.status
          : 'partial'
        : 'ready',
      results.flatMap((result) => result.snapshot.items),
      failed.length
        ? `${failed.map((result) => result.name).join(', ')} could not be fully read. ${failed[0]!.snapshot.message}`
        : showName
          ? `${instances.length} Odoo instances: assigned project tasks and activities only; access follows Odoo record rules.`
          : 'Assigned project tasks and activities only; access follows Odoo record rules.',
      results.some((result) => result.snapshot.truncated),
    );
  }
}
