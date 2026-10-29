import { HttpError, GrammyError } from 'grammy';
import { setTimeout as delay } from 'node:timers/promises';
import type { JsonLogger } from '../common/logger.js';

/** Bounded retries for read-only Telegram startup requests. */
export async function telegramStartupRead<T>(
  method: 'getMe' | 'getWebhookInfo',
  request: () => Promise<T>,
  logger: JsonLogger,
  signal: AbortSignal,
  wait: (ms: number, signal: AbortSignal) => Promise<void> = (ms, abort) =>
    delay(ms, undefined, { signal: abort }),
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await request();
    } catch (error) {
      logger.diagnostic(`telegram_${method}_failed`, error);
      const transient =
        error instanceof HttpError ||
        (error instanceof GrammyError &&
          (error.error_code === 429 || error.error_code >= 500));
      const retryAfter =
        error instanceof GrammyError && error.error_code === 429
          ? (error.parameters.retry_after ?? 0) * 1000
          : 0;
      const waitMs = Math.max(attempt * 1000, retryAfter);
      if (!transient || attempt >= 3 || signal.aborted || waitMs > 30000)
        throw error;
      logger.warn('telegram_startup_retry', {
        method,
        attempt,
        nextAttempt: attempt + 1,
        waitMs,
      });
      await wait(waitMs, signal);
    }
  }
}
