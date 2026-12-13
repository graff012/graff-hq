import { Authorization } from '../src/auth/auth.js';
import { createTaskSchema } from '../src/tasks/contracts.js';
import {
  MAX_LIST_ENTRIES,
  MAX_ODOO_INSTANCES,
  parseConfig,
} from '../src/config/config.js';
import { ConfigurationError } from '../src/common/errors.js';
import { redact } from '../src/common/logger.js';
import { extractCalls } from '../src/llm/provider.js';
import { makeConfig } from './helpers.js';

describe('security contracts', () => {
  test('allows owner private chat only', () => {
    const auth = new Authorization(makeConfig());
    expect(auth.permits('123456789')).toBe(true);
    expect(auth.permits('999')).toBe(false);
    expect(auth.permits('123456789', 'group')).toBe(false);
  });
  test('Telegram IDs are parsed without numeric conversion', () => {
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '9007199254740993',
    });
    expect(config.values.TELEGRAM_ALLOWED_USER_IDS).toEqual([
      '9007199254740993',
    ]);
  });
  test.each([
    { title: '', description: null, dueExpression: null },
    { title: ' ', description: null, dueExpression: null },
    { title: 'x'.repeat(301), description: null, dueExpression: null },
    { title: 'valid', description: 'x'.repeat(2001), dueExpression: null },
    {
      title: 'valid',
      description: null,
      dueExpression: null,
      ownerId: 'someone-else',
    },
    { title: 'valid\u0000', description: null, dueExpression: null },
  ])('rejects invalid tool arguments %#', (input) =>
    expect(createTaskSchema.safeParse(input).success).toBe(false),
  );
  test('SQL-looking title remains data', () => {
    expect(
      createTaskSchema.parse({
        title: "  Read '; DROP TABLE Task; --  ",
        description: null,
        dueExpression: null,
      }).title,
    ).toBe("Read '; DROP TABLE Task; --");
  });
  test('unknown and multiple tools cannot execute', () => {
    expect(() => extractCalls([{ name: 'shell', arguments: '{}' }])).toThrow();
    expect(() =>
      extractCalls([
        { name: 'createTask', arguments: '{}' },
        { name: 'createTask', arguments: '{}' },
      ]),
    ).toThrow();
    expect(() =>
      extractCalls([{ name: 'createTask', arguments: '{invalid' }]),
    ).toThrow();
  });
  test('invalid configuration reports names without values', () => {
    expect(() =>
      parseConfig({ DATABASE_URL: 'sensitive-invalid-value' }),
    ).toThrow('DATABASE_URL must be a valid URL');
    try {
      parseConfig({ DATABASE_URL: 'sensitive-invalid-value' });
    } catch (error) {
      expect(String(error)).not.toContain('sensitive-invalid-value');
    }
  });
  test('list length errors name the limit and do not echo entries', () => {
    const repositories = Array.from(
      { length: MAX_LIST_ENTRIES + 1 },
      (_, index) => `owner/repo-${index}`,
    );
    let error: unknown;
    try {
      makeConfig({ GITHUB_REPOSITORIES: JSON.stringify(repositories) });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConfigurationError);
    expect((error as ConfigurationError).problems).toContainEqual({
      variable: 'GITHUB_REPOSITORIES',
      problem: `has ${repositories.length} entries; at most ${MAX_LIST_ENTRIES} are allowed`,
    });
    expect(String(error)).not.toContain('repo-0');
  });
  test('malformed list JSON explains the expected shape', () => {
    expect(() => makeConfig({ GITHUB_REPOSITORIES: '["owner/repo"' })).toThrow(
      /GITHUB_REPOSITORIES is not valid JSON/,
    );
  });
  test('multiple Odoo instances override single settings', () => {
    const config = makeConfig({
      ODOO_INSTANCES: JSON.stringify([
        {
          name: 'Polychemicals',
          url: 'https://polychemicals.example',
          database: 'poly',
          userId: 7,
          apiKey: 'secret-alpha',
        },
        {
          name: 'Second',
          url: 'http://localhost:8069',
          database: 'second',
          userId: 8,
          apiKey: 'secret-beta',
          api: 'jsonrpc',
          assigneeId: 9,
        },
      ]),
      ODOO_URL: 'https://ignored.example',
      ODOO_DATABASE: 'ignored',
      ODOO_USER_ID: '1',
      ODOO_API_KEY: 'ignored',
    });
    expect(config.odooInstances).toEqual([
      {
        name: 'Polychemicals',
        url: 'https://polychemicals.example',
        database: 'poly',
        userId: 7,
        apiKey: 'secret-alpha',
        api: 'json2',
        assigneeId: 0,
      },
      {
        name: 'Second',
        url: 'http://localhost:8069',
        database: 'second',
        userId: 8,
        apiKey: 'secret-beta',
        api: 'jsonrpc',
        assigneeId: 9,
      },
    ]);
  });
  test('single Odoo settings remain a fallback', () => {
    const config = makeConfig({
      ODOO_URL: 'https://odoo.example',
      ODOO_DATABASE: 'work',
      ODOO_USER_ID: '7',
      ODOO_API_KEY: 'secret-odoo',
    });
    expect(config.odooInstances).toEqual([
      {
        name: 'Odoo',
        url: 'https://odoo.example',
        database: 'work',
        userId: 7,
        apiKey: 'secret-odoo',
        api: 'json2',
        assigneeId: 0,
      },
    ]);
  });
  test('Odoo instance errors are bounded and value-free', () => {
    const tooMany = Array.from(
      { length: MAX_ODOO_INSTANCES + 1 },
      (_, index) => ({
        name: `Odoo ${index}`,
        url: `https://odoo-${index}.example`,
        database: 'db',
        userId: 1,
        apiKey: `secret-${index}`,
      }),
    );
    let error: unknown;
    try {
      makeConfig({ ODOO_INSTANCES: JSON.stringify(tooMany) });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConfigurationError);
    expect((error as ConfigurationError).problems).toContainEqual({
      variable: 'ODOO_INSTANCES',
      problem: `must contain at most ${MAX_ODOO_INSTANCES} entries`,
    });
    expect(String(error)).not.toContain('secret-0');

    expect(() => makeConfig({ ODOO_INSTANCES: 'not-json' })).toThrow(
      /ODOO_INSTANCES is not valid JSON/,
    );
    expect(() =>
      makeConfig({
        ODOO_INSTANCES: JSON.stringify([
          {
            name: 'Same',
            url: 'https://odoo.example',
            database: 'db',
            userId: 1,
            apiKey: 'secret-one',
          },
          {
            name: 'same',
            url: 'https://odoo.example',
            database: 'db',
            userId: 1,
            apiKey: 'secret-two',
          },
        ]),
      }),
    ).toThrow(/ODOO_INSTANCES\.1\.name must be unique/);
  });
  test('enabled bot requires an allowlist', () => {
    expect(() =>
      makeConfig({
        TELEGRAM_BOT_TOKEN: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ',
        TELEGRAM_ALLOWED_USER_IDS: '',
      }),
    ).toThrow('TELEGRAM_ALLOWED_USER_IDS');
  });
  test('redacts secret fields, token URLs and database credentials', () => {
    const result = JSON.stringify(
      redact({
        apiKey: 'private',
        text: 'personal note',
        error:
          'https://api.telegram.org/bot123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ/sendMessage postgresql://user:private@host/db sk-ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      }),
    );
    expect(result).not.toContain('personal note');
    expect(result).not.toContain('private');
    expect(result).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  });
});
