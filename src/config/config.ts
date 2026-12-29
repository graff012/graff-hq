import { Global, Injectable, Module } from '@nestjs/common';
import { z } from 'zod';
import { ConfigurationError } from '../common/errors.js';

const timezone = z.string().refine((value) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}, 'must be a valid IANA timezone such as Asia/Tashkent');
const optionalSecret = z.string().default('');
export const MAX_LIST_ENTRIES = 10;
export const MAX_MTPROTO_CHANNELS = 30;
export const MAX_SEND_ALLOWLIST_ENTRIES = 20;
const CHANNEL_USERNAME_RE = /^[a-z][a-z0-9_]{3,31}$/;
const TELEGRAM_USER_ID_RE = /^[1-9]\d{4,19}$/;

function noTraversalOrControl(path: string): boolean {
  return (
    ![...path].some((char) => {
      const code = char.codePointAt(0)!;
      return code < 32 || code === 127;
    }) && !path.split(/[\\/]/).includes('..')
  );
}

const mtprotoChannels = z
  .string()
  .default('[]')
  .transform((raw, ctx): string[] => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      ctx.addIssue({
        code: 'custom',
        message: 'is not valid JSON; expected a list like \'["channel_name"]\'',
      });
      return z.NEVER;
    }
    if (!Array.isArray(parsed)) {
      ctx.addIssue({
        code: 'custom',
        message: 'must be a JSON array of strings',
      });
      return z.NEVER;
    }
    if (parsed.length > MAX_MTPROTO_CHANNELS) {
      ctx.addIssue({
        code: 'custom',
        message: `has ${parsed.length} entries; at most ${MAX_MTPROTO_CHANNELS} are allowed`,
      });
      return z.NEVER;
    }
    const normalized: string[] = [];
    for (let index = 0; index < parsed.length; index++) {
      const entry = parsed[index];
      if (typeof entry !== 'string') {
        ctx.addIssue({
          code: 'custom',
          message: `entry ${index + 1} must be a public channel username string`,
        });
        return z.NEVER;
      }
      const clean = entry.trim().replace(/^@+/, '').toLowerCase();
      if (!CHANNEL_USERNAME_RE.test(clean)) {
        ctx.addIssue({
          code: 'custom',
          message: `entry ${index + 1} must be a valid public channel username (4-32 letters, digits, underscores, starting with a letter)`,
        });
        return z.NEVER;
      }
      if (!normalized.includes(clean)) normalized.push(clean);
    }
    return normalized;
  });
const mtprotoSendAllowlist = z
  .string()
  .default('[]')
  .transform((raw, ctx): string[] => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      ctx.addIssue({
        code: 'custom',
        message: 'is not valid JSON; expected a list like \'["username"]\'',
      });
      return z.NEVER;
    }
    if (!Array.isArray(parsed)) {
      ctx.addIssue({
        code: 'custom',
        message: 'must be a JSON array of strings',
      });
      return z.NEVER;
    }
    if (parsed.length > MAX_SEND_ALLOWLIST_ENTRIES) {
      ctx.addIssue({
        code: 'custom',
        message: `has ${parsed.length} entries; at most ${MAX_SEND_ALLOWLIST_ENTRIES} are allowed`,
      });
      return z.NEVER;
    }
    const normalized: string[] = [];
    for (let index = 0; index < parsed.length; index++) {
      const entry = parsed[index];
      if (typeof entry !== 'string') {
        ctx.addIssue({
          code: 'custom',
          message: `entry ${index + 1} must be a Telegram username or numeric user ID string`,
        });
        return z.NEVER;
      }
      const clean = entry.trim().replace(/^@+/, '').toLowerCase();
      if (
        !CHANNEL_USERNAME_RE.test(clean) &&
        !TELEGRAM_USER_ID_RE.test(clean)
      ) {
        ctx.addIssue({
          code: 'custom',
          message: `entry ${index + 1} must be a valid Telegram username or positive numeric user ID`,
        });
        return z.NEVER;
      }
      if (!normalized.includes(clean)) normalized.push(clean);
    }
    return normalized;
  });
const jsonStrings = z
  .string()
  .default('[]')
  .transform((raw, ctx): string[] => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      ctx.addIssue({
        code: 'custom',
        message:
          'is not valid JSON; expected a list like \'["owner/repository"]\'',
      });
      return z.NEVER;
    }
    if (!Array.isArray(parsed)) {
      ctx.addIssue({
        code: 'custom',
        message: 'must be a JSON array of strings',
      });
      return z.NEVER;
    }
    if (parsed.length > MAX_LIST_ENTRIES) {
      ctx.addIssue({
        code: 'custom',
        message: `has ${parsed.length} entries; at most ${MAX_LIST_ENTRIES} are allowed`,
      });
      return z.NEVER;
    }
    const invalid = parsed.findIndex(
      (entry) =>
        typeof entry !== 'string' || entry.length < 1 || entry.length > 500,
    );
    if (invalid !== -1) {
      ctx.addIssue({
        code: 'custom',
        message: `entry ${invalid + 1} must be a non-empty string of at most 500 characters`,
      });
      return z.NEVER;
    }
    return parsed as string[];
  });

export interface OdooInstance {
  name: string;
  url: string;
  database: string;
  userId: number;
  apiKey: string;
  api: 'json2' | 'jsonrpc';
  assigneeId: number;
}

export const MAX_ODOO_INSTANCES = 5;

function validOdooUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}

const odooInstanceSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(
      /^[A-Za-z0-9 ._-]+$/,
      'may contain only letters, digits, spaces, dot, underscore and hyphen',
    ),
  url: z
    .string()
    .min(1)
    .refine(
      validOdooUrl,
      'must be an HTTPS base URL without credentials, query or fragment (plain HTTP only for localhost)',
    ),
  database: z.string().min(1).max(200),
  userId: z.coerce.number().int().min(1).max(2147483647),
  apiKey: z.string().min(1).max(500),
  api: z.enum(['json2', 'jsonrpc']).default('json2'),
  assigneeId: z.coerce.number().int().min(0).max(2147483647).default(0),
});

const odooInstancesSchema = z
  .array(odooInstanceSchema)
  .max(MAX_ODOO_INSTANCES)
  .superRefine((instances, ctx) => {
    const seen = new Set<string>();
    instances.forEach((instance, index) => {
      const key = instance.name.toLowerCase();
      if (seen.has(key))
        ctx.addIssue({
          code: 'custom',
          path: [index, 'name'],
          message: 'must be unique across Odoo instances',
        });
      seen.add(key);
    });
  });

const odooInstancesJson = z
  .string()
  .default('[]')
  .transform((raw, ctx): unknown => {
    try {
      return JSON.parse(raw);
    } catch {
      ctx.addIssue({
        code: 'custom',
        message:
          'is not valid JSON; expected an array of Odoo instance objects',
      });
      return z.NEVER;
    }
  })
  .pipe(odooInstancesSchema);
const schema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z
      .url()
      .refine(
        (s) => /^postgres(ql)?:/.test(s),
        'must be a PostgreSQL URL such as postgresql://user:pass@host:5432/db',
      ),
    REDIS_URL: z
      .url()
      .refine(
        (value) => /^rediss?:/.test(value),
        'must be a Redis URL such as redis://host:6379',
      )
      .default('redis://localhost:56379'),
    REMINDERS_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    REMINDER_RECONCILE_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(300000)
      .default(5000),
    QUEUE_PREFIX: z
      .string()
      .regex(
        /^[a-zA-Z0-9_-]{1,60}$/,
        'may contain only letters, digits, underscore and hyphen (1-60 characters)',
      )
      .default('graff-hq'),
    WORK_OWNER_TELEGRAM_ID: z
      .string()
      .regex(
        /^(?:[1-9]\d{0,19})?$/,
        'must be a positive numeric Telegram user ID or empty',
      )
      .default(''),
    WORK_LOCAL_REPOS: jsonStrings.refine(
      (paths) => paths.every((path) => path.startsWith('/')),
      'each entry must be an absolute path starting with /',
    ),
    WORK_REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(500)
      .max(15000)
      .default(5000),
    WORK_CACHE_SECONDS: z.coerce.number().int().min(10).max(600).default(60),
    WORK_MAX_OUTPUT_TOKENS: z.coerce
      .number()
      .int()
      .min(512)
      .max(4096)
      .default(2048),
    SCHEDULED_BRIEFINGS: z.enum(['off', 'morning', 'both']).default('off'),
    OPERATOR_ALERTS_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    XAI_SEARCH_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    XAI_API_KEY: optionalSecret,
    XAI_SEARCH_RESERVE_USD: z.coerce.number().min(0).max(10).default(0),
    HH_USER_AGENT: z
      .string()
      .min(3)
      .max(200)
      .regex(
        /^[\x20-\x7e]+$/,
        'must contain only printable ASCII characters (3-200 characters)',
      )
      .default('GRAFF-HQ/0.3'),
    HH_ALERTS_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    HH_ALERT_QUERY: z
      .string()
      .min(1)
      .max(300)
      .default('from:(hh.ru OR hh.uz) newer_than:2d'),
    HH_ALERT_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(60000)
      .max(86400000)
      .default(900000),
    HH_ALERT_MAX_RESULTS: z.coerce.number().int().min(1).max(50).default(10),
    OBSIDIAN_VAULT_PATH: z
      .string()
      .default('')
      .refine(
        (path) => !path || path.startsWith('/'),
        'must be an absolute path starting with /, or empty',
      ),
    GITHUB_TOKEN: optionalSecret,
    GITHUB_REPOSITORIES: jsonStrings.refine(
      (repos) =>
        repos.every(
          (repo) =>
            /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/.test(
              repo,
            ) && !['.', '..'].includes(repo.split('/')[1]!),
        ),
      'each entry must look like "owner/repository"',
    ),
    GITHUB_USERNAME: z
      .string()
      .regex(
        /^(?:[a-zA-Z0-9][a-zA-Z0-9-]{0,38})?$/,
        'must be a GitHub username (letters, digits, hyphen) or empty',
      )
      .default(''),
    ODOO_INSTANCES: odooInstancesJson,
    ODOO_URL: z
      .string()
      .default('')
      .refine(
        (raw) => !raw || validOdooUrl(raw),
        'must be an HTTPS base URL (plain HTTP is allowed only for localhost)',
      ),
    ODOO_DATABASE: z.string().max(200).default(''),
    ODOO_USER_ID: z.coerce.number().int().min(0).max(2147483647).default(0),
    ODOO_ASSIGNEE_ID: z.coerce.number().int().min(0).max(2147483647).default(0),
    ODOO_API_KEY: optionalSecret,
    ODOO_API: z.enum(['json2', 'jsonrpc']).default('json2'),
    GOOGLE_CLIENT_ID: optionalSecret,
    GOOGLE_CLIENT_SECRET: optionalSecret,
    GOOGLE_TOKEN_KEY: z
      .string()
      .regex(/^(?:[a-f0-9]{64})?$/i, 'must be a 64-character hex key or empty')
      .default(''),
    GOOGLE_CREDENTIALS_PATH: z
      .string()
      .min(1)
      .default('data/credentials/google.json'),
    GOOGLE_CALENDAR_ID: z.string().min(1).max(300).default('primary'),
    TELEGRAM_BOT_TOKEN: optionalSecret,
    TELEGRAM_ALLOWED_USER_IDS: z
      .string()
      .default('')
      .transform((s) =>
        s
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean),
      ),
    TZ: timezone.default('Asia/Tashkent'),
    LLM_PROVIDER: z.enum(['none', 'openai', 'deepseek']).default('openai'),
    OPENAI_API_KEY: optionalSecret,
    OPENAI_MODEL: z.string().min(1).default('gpt-6-luna'),
    VOICE_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    VOICE_MODEL: z.string().min(1).default('gpt-transcribe'),
    VOICE_MAX_SECONDS: z.coerce.number().int().min(1).max(300).default(120),
    VOICE_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .max(10000000)
      .default(5000000),
    VOICE_USD_PER_MINUTE: z.coerce.number().positive().default(0.006),
    DEEPSEEK_API_KEY: optionalSecret,
    DEEPSEEK_MODEL: z.string().min(1).default('deepseek-flash'),
    LLM_MONTHLY_BUDGET_USD: z.coerce.number().min(0).max(10000).default(10),
    LLM_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(30000),
    LLM_MAX_OUTPUT_TOKENS: z.coerce
      .number()
      .int()
      .min(256)
      .max(4096)
      .default(1024),
    OPENAI_INPUT_USD_PER_MILLION: z.coerce.number().positive().default(0.1),
    OPENAI_OUTPUT_USD_PER_MILLION: z.coerce.number().positive().default(0.5),
    DEEPSEEK_INPUT_USD_PER_MILLION: z.coerce.number().positive().default(0.3),
    DEEPSEEK_OUTPUT_USD_PER_MILLION: z.coerce.number().positive().default(1.2),
    YOUTUBE_AUDIO_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    YOUTUBE_AUDIO_BITRATE_KBPS: z.coerce
      .number()
      .int()
      .min(24)
      .max(128)
      .default(48),
    YOUTUBE_AUDIO_MAX_HOURS: z.coerce.number().int().min(1).max(12).default(6),
    YOUTUBE_AUDIO_MAX_DOWNLOAD_MB: z.coerce
      .number()
      .int()
      .min(50)
      .max(2000)
      .default(600),
    YOUTUBE_AUDIO_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(30000)
      .max(3600000)
      .default(1800000),
    YOUTUBE_COOKIES_PATH: z
      .string()
      .trim()
      .max(500)
      .default('')
      .refine(
        (path) => !path || noTraversalOrControl(path),
        'must not contain control characters or .. path segments',
      ),
    X_VIDEO_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    X_VIDEO_MAX_MINUTES: z.coerce.number().int().min(1).max(180).default(30),
    X_VIDEO_MAX_DOWNLOAD_MB: z.coerce
      .number()
      .int()
      .min(20)
      .max(1000)
      .default(250),
    X_VIDEO_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(15000)
      .max(1800000)
      .default(600000),
    X_VIDEO_COOKIES_PATH: z
      .string()
      .trim()
      .max(500)
      .default('')
      .refine(
        (path) => !path || noTraversalOrControl(path),
        'must not contain control characters or .. path segments',
      ),
    MTPROTO_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    MTPROTO_API_ID: z.coerce.number().int().min(0).max(2147483647).default(0),
    MTPROTO_API_HASH: optionalSecret,
    MTPROTO_SESSION_KEY: z
      .string()
      .regex(/^(?:[a-f0-9]{64})?$/i, 'must be a 64-character hex key or empty')
      .default(''),
    MTPROTO_SESSION_PATH: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .default('data/credentials/mtproto.json')
      .refine(
        noTraversalOrControl,
        'must not contain control characters or .. path segments',
      ),
    MTPROTO_CHANNELS: mtprotoChannels,
    MTPROTO_SYNC_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(60000)
      .max(86400000)
      .default(900000),
    MTPROTO_MAX_POSTS_PER_CHANNEL: z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .default(20),
    MTPROTO_REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(2000)
      .max(60000)
      .default(15000),
    MTPROTO_ALLOW_GROUPS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    MTPROTO_DM_READ_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    MTPROTO_DM_SEND_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    MTPROTO_SEND_ALLOWLIST: mtprotoSendAllowlist,
    DASHBOARD_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    DASHBOARD_REFRESH_MINUTES: z.coerce
      .number()
      .int()
      .min(15)
      .max(1440)
      .default(60),
    DASHBOARD_X_INTERVAL_HOURS: z.coerce
      .number()
      .int()
      .min(1)
      .max(24)
      .default(6),
    DASHBOARD_TOKEN: optionalSecret,
    TODO_REMINDER_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
  })
  .superRefine((value, ctx) => {
    if (
      value.TELEGRAM_BOT_TOKEN &&
      !/^\d+:[\w-]{20,}$/.test(value.TELEGRAM_BOT_TOKEN)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['TELEGRAM_BOT_TOKEN'],
        message: 'must look like <numeric-id>:<token>',
      });
    }
    if (
      value.TELEGRAM_BOT_TOKEN &&
      value.TELEGRAM_ALLOWED_USER_IDS.length === 0
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['TELEGRAM_ALLOWED_USER_IDS'],
        message: 'is required when TELEGRAM_BOT_TOKEN is set',
      });
    }
    if (
      value.TELEGRAM_ALLOWED_USER_IDS.some((id) => !/^[1-9]\d{0,19}$/.test(id))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['TELEGRAM_ALLOWED_USER_IDS'],
        message: 'must be comma-separated positive integer Telegram user IDs',
      });
    }
    if (value.MTPROTO_ENABLED) {
      if (value.MTPROTO_API_ID <= 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['MTPROTO_API_ID'],
          message: 'must be greater than 0 when MTPROTO_ENABLED is true',
        });
      }
      if (!value.MTPROTO_API_HASH) {
        ctx.addIssue({
          code: 'custom',
          path: ['MTPROTO_API_HASH'],
          message: 'is required when MTPROTO_ENABLED is true',
        });
      }
      if (!value.MTPROTO_SESSION_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['MTPROTO_SESSION_KEY'],
          message: 'is required when MTPROTO_ENABLED is true',
        });
      }
      if (
        value.MTPROTO_CHANNELS.length === 0 &&
        !value.MTPROTO_DM_READ_ENABLED &&
        !value.MTPROTO_DM_SEND_ENABLED
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['MTPROTO_CHANNELS'],
          message:
            'must contain at least one channel (or enable MTPROTO_DM_READ_ENABLED / MTPROTO_DM_SEND_ENABLED) when MTPROTO_ENABLED is true',
        });
      }
    }
  });

export type Settings = z.infer<typeof schema>;

function describeIssue(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case 'custom':
      return issue.message;
    case 'invalid_type': {
      const received = 'received' in issue ? issue.received : undefined;
      if (received == null || received === 'undefined') return 'is required';
      return issue.expected === 'array'
        ? 'must be a JSON array'
        : `must be ${issue.expected}`;
    }
    case 'invalid_value':
      return `must be one of: ${issue.values.map(String).join(', ')}`;
    case 'invalid_format':
      return issue.format === 'url'
        ? 'must be a valid URL'
        : 'has an invalid format';
    case 'too_big':
      return issue.origin === 'array'
        ? `must contain at most ${issue.maximum} entries`
        : issue.origin === 'string'
          ? `must be at most ${issue.maximum} characters`
          : `must be at most ${issue.maximum}`;
    case 'too_small':
      return issue.origin === 'array'
        ? `must contain at least ${issue.minimum} entries`
        : issue.origin === 'string'
          ? `must be at least ${issue.minimum} characters`
          : `must be at least ${issue.minimum}`;
    default:
      return 'is invalid';
  }
}

export function parseConfig(env: NodeJS.ProcessEnv): Settings {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigurationError(
      parsed.error.issues.map((issue) => ({
        variable: issue.path.map(String).join('.') || '(root)',
        problem: describeIssue(issue),
      })),
    );
  }
  return parsed.data;
}

@Injectable()
export class AppConfig {
  readonly values = parseConfig(process.env);
  get odooInstances(): readonly OdooInstance[] {
    if (this.values.ODOO_INSTANCES.length) return this.values.ODOO_INSTANCES;
    const {
      ODOO_URL: url,
      ODOO_DATABASE: database,
      ODOO_API_KEY: apiKey,
      ODOO_USER_ID: userId,
      ODOO_API: api,
      ODOO_ASSIGNEE_ID: assigneeId,
    } = this.values;
    if (!url || !database || !apiKey) return [];
    return [{ name: 'Odoo', url, database, userId, apiKey, api, assigneeId }];
  }
  get hhAlertsConfigured(): boolean {
    return (
      this.values.HH_ALERTS_ENABLED &&
      !!this.values.GOOGLE_CLIENT_ID &&
      !!this.values.GOOGLE_CLIENT_SECRET &&
      !!this.values.GOOGLE_TOKEN_KEY
    );
  }
  get workOwnerTelegramId(): string | undefined {
    return (
      this.values.WORK_OWNER_TELEGRAM_ID ||
      (this.values.TELEGRAM_ALLOWED_USER_IDS.length === 1
        ? this.values.TELEGRAM_ALLOWED_USER_IDS[0]
        : undefined)
    );
  }
  get aiEnabled(): boolean {
    return this.values.LLM_PROVIDER === 'openai'
      ? !!this.values.OPENAI_API_KEY
      : this.values.LLM_PROVIDER === 'deepseek'
        ? !!this.values.DEEPSEEK_API_KEY
        : false;
  }
}

@Global()
@Module({ providers: [AppConfig], exports: [AppConfig] })
export class ConfigModule {}
