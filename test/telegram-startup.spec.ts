import { jest } from '@jest/globals';
import { HttpError, GrammyError } from 'grammy';
import { telegramStartupRead } from '../src/telegram/startup.js';
import { errorCode, ConfigurationError } from '../src/common/errors.js';
import { JsonLogger } from '../src/common/logger.js';

function setup() {
  const logger = {
    diagnostic: jest.fn(),
    warn: jest.fn(),
  } as unknown as JsonLogger;
  const abort = new AbortController();
  const wait = jest
    .fn<(ms: number, signal: AbortSignal) => Promise<void>>()
    .mockResolvedValue(undefined);
  const request = jest
    .fn<() => Promise<{ id: number }>>()
    .mockResolvedValue({ id: 1 });
  return { logger, abort, wait, request };
}

describe('Telegram startup read recovery', () => {
  test('a transient HTTP failure retries and returns the bot identity', async () => {
    const { logger, abort, wait, request } = setup();
    request.mockRejectedValueOnce(
      new HttpError(
        'Network request failed',
        Object.assign(new Error('private detail'), { code: 'ECONNRESET' }),
      ),
    );
    await expect(
      telegramStartupRead('getMe', request, logger, abort.signal, wait),
    ).resolves.toEqual({ id: 1 });
    expect(request).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(1000, abort.signal);
  });
  test('persistent HTTP failure stops after three attempts', async () => {
    const { logger, abort, wait, request } = setup();
    const error = new HttpError(
      'Network request failed',
      new Error('private detail'),
    );
    request.mockRejectedValue(error);
    await expect(
      telegramStartupRead('getMe', request, logger, abort.signal, wait),
    ).rejects.toBe(error);
    expect(request).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });
  test('invalid token fails immediately', async () => {
    const { logger, abort, wait, request } = setup();
    const error = new GrammyError(
      'Request failed',
      { ok: false, error_code: 401, description: 'Unauthorized' },
      'getMe',
      {},
    );
    request.mockRejectedValue(error);
    await expect(
      telegramStartupRead('getMe', request, logger, abort.signal, wait),
    ).rejects.toBe(error);
    expect(request).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
    expect(errorCode(error)).toBe('TELEGRAM_API_401');
  });
  test('server errors retry webhook inspection', async () => {
    const { logger, abort, wait, request } = setup();
    request.mockRejectedValueOnce(
      new GrammyError(
        'Request failed',
        { ok: false, error_code: 502, description: 'Bad gateway' },
        'getWebhookInfo',
        {},
      ),
    );
    await expect(
      telegramStartupRead(
        'getWebhookInfo',
        request,
        logger,
        abort.signal,
        wait,
      ),
    ).resolves.toEqual({ id: 1 });
    expect(request).toHaveBeenCalledTimes(2);
  });
  test('rate-limit retry-after is respected', async () => {
    const { logger, abort, wait, request } = setup();
    request.mockRejectedValueOnce(
      new GrammyError(
        'Request failed',
        {
          ok: false,
          error_code: 429,
          description: 'Rate limited',
          parameters: { retry_after: 5 },
        },
        'getMe',
        {},
      ),
    );
    await telegramStartupRead('getMe', request, logger, abort.signal, wait);
    expect(wait).toHaveBeenCalledWith(5000, abort.signal);
  });
  test('a long rate-limit delay ends startup without retrying early', async () => {
    const { logger, abort, wait, request } = setup();
    const error = new GrammyError(
      'Request failed',
      {
        ok: false,
        error_code: 429,
        description: 'Rate limited',
        parameters: { retry_after: 60 },
      },
      'getMe',
      {},
    );
    request.mockRejectedValue(error);
    await expect(
      telegramStartupRead('getMe', request, logger, abort.signal, wait),
    ).rejects.toBe(error);
    expect(wait).not.toHaveBeenCalled();
  });
  test('shutdown aborts before making a request', async () => {
    const { logger, abort, wait, request } = setup();
    abort.abort();
    await expect(
      telegramStartupRead('getMe', request, logger, abort.signal, wait),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
});

describe('safe wrapped error diagnostics', () => {
  test('multiline provider messages cannot masquerade as stack frames', () => {
    const error = new Error('Private payload\n    at PRIVATE_NOTE_CONTENT');
    const write = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      new JsonLogger().diagnostic('provider_failed', error);
      const output = write.mock.calls.map(([line]) => String(line)).join('');
      expect(output).not.toContain('PRIVATE_NOTE_CONTENT');
      expect(output).not.toContain('Private payload');
    } finally {
      write.mockRestore();
    }
  });
  test('unwraps nested DNS errors without logging secrets or payloads', () => {
    const token = '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const cause = Object.assign(
      new Error(`request to https://api.telegram.org/bot${token}/getMe failed`),
      { code: 'EAI_AGAIN' },
    );
    const error = new HttpError(
      'Network request failed',
      new Error('private message', { cause }),
    );
    const write = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      new JsonLogger().diagnostic('startup_failed', error);
      const output = write.mock.calls.map(([line]) => String(line)).join('');
      expect(output).toContain('EAI_AGAIN');
      expect(output).not.toContain(token);
      expect(output).not.toContain('private message');
    } finally {
      write.mockRestore();
    }
  });
  test('unwraps aggregate connection errors', () => {
    const error = new HttpError(
      'Network request failed',
      new AggregateError([
        Object.assign(new Error('private detail'), { code: 'ENETUNREACH' }),
      ]),
    );
    expect(errorCode(error)).toBe('ENETUNREACH');
  });
  test('cyclic causes terminate safely', () => {
    const error: { cause?: unknown } = {};
    error.cause = error;
    expect(errorCode(error)).toBe('INTERNAL_ERROR');
  });
  test('configuration errors log actionable problems without stacks or values', () => {
    const error = new ConfigurationError([
      {
        variable: 'GITHUB_REPOSITORIES',
        problem: 'has 11 entries; at most 10 are allowed',
      },
    ]);
    const write = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      new JsonLogger().diagnostic('startup_failed', error);
      const line = String(write.mock.calls[0]?.[0]);
      expect(JSON.parse(line).details[0]).toEqual({
        errorCode: 'INVALID_CONFIGURATION',
        message: 'GITHUB_REPOSITORIES has 11 entries; at most 10 are allowed',
        problems: [
          {
            variable: 'GITHUB_REPOSITORIES',
            problem: 'has 11 entries; at most 10 are allowed',
          },
        ],
      });
      expect(line).not.toContain('    at ');
    } finally {
      write.mockRestore();
    }
  });
});
