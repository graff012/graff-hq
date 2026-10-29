import { Authorization } from '../src/auth/auth.js';
import { createTaskSchema } from '../src/tasks/contracts.js';
import { parseConfig } from '../src/config/config.js';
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
    ).toThrow('DATABASE_URL');
    try {
      parseConfig({ DATABASE_URL: 'sensitive-invalid-value' });
    } catch (error) {
      expect(String(error)).not.toContain('sensitive-invalid-value');
    }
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
