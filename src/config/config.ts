import { Global, Injectable, Module } from '@nestjs/common';
import { z } from 'zod';

const timezone = z.string().refine((value) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}, 'Invalid IANA timezone');
const optionalSecret = z.string().default('');
const jsonStrings = z
  .string()
  .default('[]')
  .transform((raw, ctx): string[] => {
    try {
      return z.array(z.string().min(1).max(500)).max(8).parse(JSON.parse(raw));
    } catch {
      ctx.addIssue({
        code: 'custom',
        message: 'Expected a JSON array of at most eight strings',
      });
      return z.NEVER;
    }
  });
const schema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.url().refine((s) => /^postgres(ql)?:/.test(s)),
    REDIS_URL: z
      .url()
      .refine((value) => /^rediss?:/.test(value))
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
      .regex(/^[a-zA-Z0-9_-]{1,60}$/)
      .default('graff-hq'),
    WORK_OWNER_TELEGRAM_ID: z
      .string()
      .regex(/^(?:[1-9]\d{0,19})?$/)
      .default(''),
    WORK_LOCAL_REPOS: jsonStrings.refine(
      (paths) => paths.every((path) => path.startsWith('/')),
      'Absolute repository paths required',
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
      .regex(/^[\x20-\x7e]+$/)
      .default('GRAFF-HQ/0.3'),
    OBSIDIAN_VAULT_PATH: z
      .string()
      .default('')
      .refine(
        (path) => !path || path.startsWith('/'),
        'Absolute vault path required',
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
      'Expected owner/repository identifiers',
    ),
    GITHUB_USERNAME: z
      .string()
      .regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9-]{0,38})?$/)
      .default(''),
    ODOO_URL: z
      .string()
      .default('')
      .refine((raw) => {
        if (!raw) return true;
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
      }, 'HTTPS Odoo URL required, except local development'),
    ODOO_DATABASE: z.string().max(200).default(''),
    ODOO_USER_ID: z.coerce.number().int().min(0).max(2147483647).default(0),
    ODOO_ASSIGNEE_ID: z.coerce.number().int().min(0).max(2147483647).default(0),
    ODOO_API_KEY: optionalSecret,
    ODOO_API: z.enum(['json2', 'jsonrpc']).default('json2'),
    GOOGLE_CLIENT_ID: optionalSecret,
    GOOGLE_CLIENT_SECRET: optionalSecret,
    GOOGLE_TOKEN_KEY: z
      .string()
      .regex(/^(?:[a-f0-9]{64})?$/i)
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
  })
  .superRefine((value, ctx) => {
    if (
      value.TELEGRAM_BOT_TOKEN &&
      !/^\d+:[\w-]{20,}$/.test(value.TELEGRAM_BOT_TOKEN)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['TELEGRAM_BOT_TOKEN'],
        message: 'Invalid token format',
      });
    }
    if (
      value.TELEGRAM_BOT_TOKEN &&
      value.TELEGRAM_ALLOWED_USER_IDS.length === 0
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['TELEGRAM_ALLOWED_USER_IDS'],
        message: 'Allowlist required when bot enabled',
      });
    }
    if (
      value.TELEGRAM_ALLOWED_USER_IDS.some((id) => !/^[1-9]\d{0,19}$/.test(id))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['TELEGRAM_ALLOWED_USER_IDS'],
        message: 'Expected comma-separated positive integer IDs',
      });
    }
  });

export type Settings = z.infer<typeof schema>;
export function parseConfig(env: NodeJS.ProcessEnv): Settings {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // Report variable names only: Zod errors can otherwise disclose input values.
    throw new Error(
      `Invalid configuration: ${[...new Set(parsed.error.issues.map((i) => i.path.join('.')))].join(', ')}`,
    );
  }
  return parsed.data;
}

@Injectable()
export class AppConfig {
  readonly values = parseConfig(process.env);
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
