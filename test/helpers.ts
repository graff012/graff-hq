import 'reflect-metadata';
import { AppConfig, parseConfig } from '../src/config/config.js';

export function makeConfig(overrides: NodeJS.ProcessEnv = {}): AppConfig {
  const config = Object.create(AppConfig.prototype) as AppConfig;
  Object.defineProperty(config, 'values', {
    value: parseConfig({
      DATABASE_URL: 'postgresql://test:test@localhost:55439/graffhq_test',
      TELEGRAM_ALLOWED_USER_IDS: '123456789',
      LLM_PROVIDER: 'none',
      ...overrides,
    }),
  });
  return config;
}
