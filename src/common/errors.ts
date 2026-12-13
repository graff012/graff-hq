export interface ConfigurationProblem {
  readonly variable: string;
  readonly problem: string;
}

/**
 * Invalid environment configuration. Carries structured, value-free problems so
 * logs can report what is wrong without echoing secrets from `.env`.
 */
export class ConfigurationError extends Error {
  readonly code = 'INVALID_CONFIGURATION';
  constructor(readonly problems: readonly ConfigurationProblem[]) {
    super(
      `Invalid configuration:\n${problems
        .map(({ variable, problem }) => `  ${variable} ${problem}`)
        .join('\n')}`,
    );
    this.name = 'ConfigurationError';
  }
  get summary(): string {
    return this.problems
      .map(({ variable, problem }) => `${variable} ${problem}`)
      .join('; ');
  }
}

export class UserError extends Error {
  constructor(
    readonly code: string,
    readonly friendly: string,
  ) {
    super(code);
  }
}

export function errorCode(error: unknown): string {
  const pending: unknown[] = [error];
  const visited = new Set<object>();
  let fallback = 'INTERNAL_ERROR';
  for (let checked = 0; pending.length && checked < 12; checked++) {
    const current = pending.shift();
    if (current instanceof UserError) return current.code;
    if (!current || typeof current !== 'object' || visited.has(current))
      continue;
    visited.add(current);
    const details = current as Record<string, unknown>;
    if (
      typeof details.code === 'string' &&
      /^[A-Z0-9_]{1,40}$/.test(details.code)
    )
      return details.code;
    if (
      typeof details.error_code === 'number' &&
      Number.isInteger(details.error_code) &&
      details.error_code >= 100 &&
      details.error_code <= 599
    )
      return `TELEGRAM_API_${details.error_code}`;
    if (
      typeof details.status === 'number' &&
      Number.isInteger(details.status) &&
      details.status >= 100 &&
      details.status <= 599
    )
      fallback = `HTTP_${details.status}`;
    if (details.name === 'HttpError' && fallback === 'INTERNAL_ERROR')
      fallback = 'TELEGRAM_NETWORK_ERROR';
    // grammY wraps the fetch error under .error; Node may add .cause or an
    // AggregateError.errors array. Never return their messages, URLs or payloads.
    pending.push(details.error, details.cause);
    if (Array.isArray(details.errors))
      pending.push(...details.errors.slice(0, 4));
  }
  return fallback;
}
