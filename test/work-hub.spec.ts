import { jest } from '@jest/globals';
import { WorkService } from '../src/work/work.js';
import { workRequest } from '../src/work/commands.js';
import { snapshot, workItem } from '../src/work/http.js';
import { Authorization } from '../src/auth/auth.js';
import type { Database } from '../src/database/database.js';
import type { AiBudget } from '../src/llm/budget.js';
import type { LlmProvider } from '../src/llm/provider.js';
import type { JsonLogger } from '../src/common/logger.js';
import type { LocalWorkSource } from '../src/work/local.js';
import type { GitHubWorkSource } from '../src/work/github.js';
import type { OdooWorkSource } from '../src/work/odoo.js';
import type { GoogleWorkSource } from '../src/work/google.js';
import { makeConfig } from './helpers.js';

const ctx = {
  ownerId: 'primary',
  sourceKey: 'work-request',
  requestId: 'work-request',
  receivedAt: new Date(),
  timezone: 'Asia/Tashkent',
};
function setup() {
  const config = makeConfig({
    TELEGRAM_ALLOWED_USER_IDS: '123456789,999',
    WORK_OWNER_TELEGRAM_ID: '123456789',
    LLM_PROVIDER: 'openai',
    OPENAI_API_KEY: 'private-openai-fixture',
    GOOGLE_CLIENT_SECRET: 'private-client-fixture',
  });
  const user = async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    telegramId: where.id === 'primary' ? '123456789' : '999',
    active: true,
  });
  const db = {
    user: { findUnique: user, findUniqueOrThrow: user },
  } as unknown as Database;
  const record = workItem(
    'local',
    'known-project',
    'Work project',
    'Changes waiting for review',
  );
  const local = {
    configured: true,
    collect: jest
      .fn<LocalWorkSource['collect']>()
      .mockResolvedValue(snapshot('local', 'ready', [record])),
  };
  const github = {
    configured: false,
    collect: jest
      .fn<GitHubWorkSource['collect']>()
      .mockResolvedValue(snapshot('github', 'setup_needed')),
  };
  const odoo = {
    configured: false,
    collect: jest
      .fn<OdooWorkSource['collect']>()
      .mockResolvedValue(snapshot('odoo', 'setup_needed')),
  };
  const google = {
    configured: jest
      .fn<GoogleWorkSource['configured']>()
      .mockResolvedValue(false),
    gmail: jest
      .fn<GoogleWorkSource['gmail']>()
      .mockResolvedValue(snapshot('gmail', 'setup_needed')),
    calendar: jest
      .fn<GoogleWorkSource['calendar']>()
      .mockResolvedValue(snapshot('calendar', 'setup_needed')),
  };
  const provider = {
    interpret: jest.fn<LlmProvider['interpret']>(),
    summarizeWork: jest
      .fn<NonNullable<LlmProvider['summarizeWork']>>()
      .mockResolvedValue({
        summary: {
          summary: 'Review the pending work.',
          priorities: [
            {
              sourceId: record.id,
              reason: 'Review these changes before starting more work.',
            },
          ],
          caveats: [],
        },
        inputTokens: 100,
        outputTokens: 80,
      }),
  };
  const budget = {
    reserve: jest.fn<AiBudget['reserve']>().mockResolvedValue('reservation'),
    reconcile: jest.fn<AiBudget['reconcile']>().mockResolvedValue(undefined),
  };
  const logger = { diagnostic: jest.fn() } as unknown as JsonLogger;
  const service = new WorkService(
    config,
    db,
    new Authorization(config),
    budget as unknown as AiBudget,
    provider,
    local as unknown as LocalWorkSource,
    github as unknown as GitHubWorkSource,
    odoo as unknown as OdooWorkSource,
    google as unknown as GoogleWorkSource,
    logger,
  );
  return { service, provider, budget, local, github, odoo, google, record };
}

describe('work source authorization and caching', () => {
  test('other bot-allowed users cannot read global work connections or cached data', async () => {
    const { service, local } = setup();
    await service.prepare(ctx, { mode: 'overview', source: 'local' });
    await expect(
      service.prepare(
        { ...ctx, ownerId: 'other' },
        { mode: 'overview', source: 'local' },
      ),
    ).rejects.toThrow('WORK_OWNER_REQUIRED');
    expect(local.collect).toHaveBeenCalledTimes(1);
  });
  test('connection status checks configuration without source requests or model usage', async () => {
    const { service, local, github, odoo, google, provider, budget } = setup();
    const result = await service.prepare(ctx, {
      mode: 'connections',
      source: 'all',
    });
    expect(result.text).toContain('setup needed');
    expect(local.collect).not.toHaveBeenCalled();
    expect(github.collect).not.toHaveBeenCalled();
    expect(odoo.collect).not.toHaveBeenCalled();
    expect(google.gmail).not.toHaveBeenCalled();
    expect(google.calendar).not.toHaveBeenCalled();
    expect(provider.summarizeWork).not.toHaveBeenCalled();
    expect(budget.reserve).not.toHaveBeenCalled();
  });
  test('coalesces repeated reads and caches the bounded snapshot', async () => {
    const { service, local } = setup();
    await Promise.all([
      service.prepare(ctx, { mode: 'overview', source: 'local' }),
      service.prepare(ctx, { mode: 'overview', source: 'local' }),
    ]);
    expect(local.collect).toHaveBeenCalledTimes(1);
  });
  test('an unavailable source remains explicit instead of inventing records', async () => {
    const { service, local } = setup();
    local.collect.mockRejectedValue(new Error('private provider detail'));
    const result = await service.prepare(ctx, {
      mode: 'overview',
      source: 'local',
    });
    expect(result.text).toContain('unavailable');
    expect(result.text).not.toContain('private provider detail');
  });
});

describe('grounded, read-only work analysis', () => {
  test('reserves the work output cap and validates exact source references', async () => {
    const { service, budget, record } = setup();
    const result = await service.prepare(ctx, {
      mode: 'briefing',
      source: 'local',
    });
    expect(result.text).toContain('Suggested priorities');
    expect(result.text).toContain(record.id);
    expect(budget.reserve).toHaveBeenCalledWith(
      ctx.requestId,
      expect.any(String),
      expect.any(String),
      2048,
    );
    expect(budget.reconcile).toHaveBeenCalledWith('reservation', 100, 80);
  });
  test('a fabricated source reference falls back to verified records', async () => {
    const { service, provider } = setup();
    provider.summarizeWork.mockResolvedValue({
      summary: {
        summary: 'Invented client facts',
        priorities: [
          { sourceId: 'not-in-this-snapshot', reason: 'Invented reason' },
        ],
        caveats: [],
      },
      inputTokens: 50,
      outputTokens: 30,
    });
    const result = await service.prepare(ctx, {
      mode: 'briefing',
      source: 'local',
    });
    expect(result.text).toContain('AI analysis is unavailable');
    expect(result.text).toContain('Work project');
    expect(result.text).not.toContain('Invented client facts');
  });
  test('summary responses cannot introduce tool actions', async () => {
    const { service, provider } = setup();
    provider.summarizeWork.mockResolvedValue({
      summary: {
        summary: 'summary',
        priorities: [],
        caveats: [],
        tool: { name: 'completeTask', number: 1 },
      },
    });
    const result = await service.prepare(ctx, {
      mode: 'briefing',
      source: 'local',
    });
    expect(result.text).toContain('AI analysis is unavailable');
    expect(provider.interpret).not.toHaveBeenCalled();
  });
  test('configured secrets and arbitrary embedded URLs are removed from model data', async () => {
    const { service, provider, local } = setup();
    local.collect.mockResolvedValue(
      snapshot('local', 'ready', [
        workItem(
          'local',
          'test',
          'private-openai-fixture',
          'private-client-fixture https://evil.invalid/secret',
        ),
      ]),
    );
    await service.prepare(ctx, { mode: 'briefing', source: 'local' });
    const data = provider.summarizeWork.mock.calls[0]![0];
    expect(data).not.toContain('private-openai-fixture');
    expect(data).not.toContain('private-client-fixture');
    expect(data).not.toContain('evil.invalid');
  });
  test('budget failures preserve useful source data without calling the model', async () => {
    const { service, provider, budget } = setup();
    const { UserError } = await import('../src/common/errors.js');
    budget.reserve.mockRejectedValue(
      new UserError('AI_BUDGET', 'AI budget reached.'),
    );
    const result = await service.prepare(ctx, {
      mode: 'briefing',
      source: 'local',
    });
    expect(result.text).toContain('AI budget reached');
    expect(result.text).toContain('Work project');
    expect(provider.summarizeWork).not.toHaveBeenCalled();
  });
  test('no source fetch begins when the input lease time budget has elapsed', async () => {
    const { service, local } = setup();
    await expect(
      service.prepare(
        ctx,
        { mode: 'overview', source: 'local' },
        Date.now() - 1,
      ),
    ).rejects.toThrow('WORK_REQUEST_TIMEOUT');
    expect(local.collect).not.toHaveBeenCalled();
  });
});

test('work command parsing restricts sources to the known catalog', () => {
  expect(workRequest('/work github')).toEqual({
    mode: 'overview',
    source: 'github',
  });
  expect(workRequest('/briefing')).toEqual({ mode: 'briefing', source: 'all' });
  expect(() => workRequest('/work https://evil.invalid')).toThrow(
    'INVALID_WORK_SOURCE',
  );
  expect(workRequest('/tasks')).toBeNull();
});
