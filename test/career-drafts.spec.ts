import { jest } from '@jest/globals';
import { CareerDraftService, parseDraftInput } from '../src/career/drafts.js';
import { Authorization } from '../src/auth/auth.js';
import type { Database } from '../src/database/database.js';
import type { AiBudget } from '../src/llm/budget.js';
import type { LlmProvider } from '../src/llm/provider.js';
import { JsonLogger } from '../src/common/logger.js';
import { makeConfig } from './helpers.js';

const ctx = {
  ownerId: 'owner',
  requestId: 'draft-request',
  sourceKey: 'draft-request',
  receivedAt: new Date(),
  timezone: 'Asia/Tashkent',
};
const raw =
  'Backend Developer | Acme | TypeScript and SQL | Built a TypeScript service; Wrote SQL reports; Maintained an Odoo deployment; Worked with Redis';

function setup(enabled = true, active = true) {
  const config = makeConfig({
    LLM_PROVIDER: enabled ? 'openai' : 'none',
    OPENAI_API_KEY: enabled ? 'test-placeholder-secret' : '',
  });
  const db = {
    user: { findUnique: async () => ({ active, telegramId: '123456789' }) },
  } as unknown as Database;
  const budget = {
    reserve: jest.fn<AiBudget['reserve']>().mockResolvedValue('usage'),
    reconcile: jest.fn<AiBudget['reconcile']>().mockResolvedValue(undefined),
  };
  const provider = {
    interpret: async () => ({ proposal: { kind: 'clarify' as const } }),
    summarizeWork: jest
      .fn<NonNullable<LlmProvider['summarizeWork']>>()
      .mockResolvedValue({
        summary: {
          summary: 'Invented Harvard qualification',
          priorities: [
            { sourceId: 'evidence-2', reason: 'Invented ten years experience' },
          ],
          caveats: [],
        },
        inputTokens: 10,
        outputTokens: 10,
      }),
  };
  const service = new CareerDraftService(
    config,
    db,
    new Authorization(config),
    budget as unknown as AiBudget,
    provider,
    new JsonLogger(),
  );
  return { service, budget, provider };
}

describe('private application draft', () => {
  test('parses bounded explicit facts and allows blank optional details', () => {
    expect(parseDraftInput('Engineer | | | ')).toEqual({
      role: 'Engineer',
      employer: '',
      requirements: '',
      evidence: [],
    });
    expect(() => parseDraftInput('Engineer | only two fields')).toThrow(
      'INVALID_DRAFT',
    );
    expect(() =>
      parseDraftInput('Engineer | A | job | a; b; c; d; e; f'),
    ).toThrow('INVALID_DRAFT');
  });
  test('AI selects only owner-provided evidence and never contributes invented prose', async () => {
    const { service, budget, provider } = setup();
    const result = await service.prepare(ctx, raw);
    expect(result.text).toContain('Wrote SQL reports');
    expect(result.text).not.toContain('Built a TypeScript service');
    expect(result.text).not.toContain('Invented Harvard qualification');
    expect(result.text).not.toContain('Invented ten years experience');
    expect(result.text).toContain('No application or message has been sent.');
    expect(budget.reserve).toHaveBeenCalledTimes(1);
    expect(budget.reconcile).toHaveBeenCalledWith('usage', 10, 10);
    const sent = JSON.parse(provider.summarizeWork.mock.calls[0]![0]) as Record<
      string,
      unknown
    >;
    expect(sent.role).toBe('Backend Developer');
    expect(sent).not.toHaveProperty('employer');
  });
  test('invalid AI references fall back to user text without inventing evidence', async () => {
    const { service, provider } = setup();
    provider.summarizeWork.mockResolvedValue({
      summary: {
        summary: 'bad',
        priorities: [{ sourceId: 'evidence-999', reason: 'fake' }],
        caveats: [],
      },
      inputTokens: 1,
      outputTokens: 1,
    });
    const result = await service.prepare(ctx, raw);
    expect(result.text).toContain('Built a TypeScript service');
    expect(result.text).not.toContain('evidence-999');
    expect(result.text).not.toContain('fake');
  });
  test('works without AI and supplies placeholders for missing details', async () => {
    const { service, provider, budget } = setup(false);
    const result = await service.prepare(ctx, 'Engineer | | | ');
    expect(result.text).toContain('[hiring team or contact]');
    expect(result.text).toContain('[Add your relevant experience or skills]');
    expect(provider.summarizeWork).not.toHaveBeenCalled();
    expect(budget.reserve).not.toHaveBeenCalled();
  });
  test('blocks unauthorized owners and credentials before model calls', async () => {
    const unauthorized = setup(true, false);
    await expect(unauthorized.service.prepare(ctx, raw)).rejects.toThrow(
      'FORBIDDEN',
    );
    expect(unauthorized.provider.summarizeWork).not.toHaveBeenCalled();
    const allowed = setup();
    await expect(
      allowed.service.prepare(
        ctx,
        'Engineer | Acme | | test-placeholder-secret',
      ),
    ).rejects.toThrow('DRAFT_CONTAINS_SECRET');
    expect(allowed.budget.reserve).not.toHaveBeenCalled();
  });
  test('provider failure retains an uncertain reservation and falls back', async () => {
    const { service, provider, budget } = setup();
    provider.summarizeWork.mockRejectedValue(new Error('network failure'));
    const result = await service.prepare(ctx, raw);
    expect(result.text).toContain('Built a TypeScript service');
    expect(budget.reconcile).toHaveBeenCalledWith('usage');
  });
});
