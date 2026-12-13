import { Injectable, type LoggerService } from '@nestjs/common';
import { ConfigurationError, errorCode as safeErrorCode } from './errors.js';

const sensitive =
  /token|secret|password|authorization|api.?key|text|payload|prompt|content/i;
export function redact(value: unknown): unknown {
  if (typeof value === 'string')
    return value
      .replace(/\b(?:bot)?\d{5,}:[\w-]{20,}\b/g, '[redacted-token]')
      .replace(/\b(?:sk-|sk_)[A-Za-z0-9_-]+/g, '[redacted-key]')
      .replace(/(postgres(?:ql)?:\/\/)[^\s]+/g, '$1[redacted]');
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, val]) => [
        key,
        sensitive.test(key) ? '[redacted]' : redact(val),
      ]),
    );
  return value;
}

@Injectable()
export class JsonLogger implements LoggerService {
  private write(level: string, event: unknown, details?: unknown): void {
    const configuration = event instanceof ConfigurationError;
    const record: Record<string, unknown> = {
      time: new Date().toISOString(),
      level,
      event: configuration
        ? {
            errorCode: event.code,
            message: event.summary,
            problems: event.problems,
          }
        : redact(event),
    };
    if (!configuration) record.details = redact(details);
    process.stdout.write(`${JSON.stringify(record)}\n`);
  }
  log(message: unknown, ...details: unknown[]): void {
    this.write('info', message, details);
  }
  error(message: unknown, ...details: unknown[]): void {
    this.write('error', message, details);
  }
  warn(message: unknown, ...details: unknown[]): void {
    this.write('warn', message, details);
  }
  debug(message: unknown, ...details: unknown[]): void {
    this.write('debug', message, details);
  }
  verbose(message: unknown, ...details: unknown[]): void {
    this.write('debug', message, details);
  }
  diagnostic(event: string, error: unknown, requestId?: string): void {
    if (error instanceof ConfigurationError) {
      // Configuration problems are already value-free and actionable; a stack
      // adds noise without helping the operator fix `.env`.
      this.error(event, {
        requestId,
        errorCode: error.code,
        message: error.summary,
        problems: error.problems,
      });
      return;
    }
    // Preserve stack locations without provider/database exception messages or payloads.
    const prefix =
      error instanceof Error
        ? `${error.name}${error.message ? `: ${error.message}` : ''}`
        : '';
    const stack =
      error instanceof Error && error.stack?.startsWith(prefix)
        ? error.stack
            .slice(prefix.length)
            .split('\n')
            .filter((line) => /^\s+at /.test(line))
            .join('\n')
        : undefined;
    const classified = safeErrorCode(error);
    const errorCode =
      classified === 'INTERNAL_ERROR' &&
      error instanceof Error &&
      /^[A-Z0-9_]{1,80}$/.test(error.message)
        ? error.message
        : classified;
    this.error(event, { requestId, errorCode, stack });
  }
}
