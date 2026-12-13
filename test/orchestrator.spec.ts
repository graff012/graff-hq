import { jest } from '@jest/globals';
import { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { Authorization } from '../src/auth/auth.js';
import { AiBudget } from '../src/llm/budget.js';
import { Database } from '../src/database/database.js';
import type { LlmProvider } from '../src/llm/provider.js';
import { makeConfig } from './helpers.js';

describe('orchestrator policy', () => {
  const ctx = {
    ownerId: 'owner',
    sourceKey: 'request:createTask',
    requestId: 'request',
    receivedAt: new Date('2026-10-14T10:00:00Z'),
    timezone: 'Asia/Tashkent',
  };
  function setup(enabled = true, allowed = true) {
    const config = makeConfig({
      LLM_PROVIDER: enabled ? 'openai' : 'none',
      OPENAI_API_KEY: enabled ? 'test-placeholder' : '',
    });
    const db = {
      user: {
        findUnique: jest.fn<() => Promise<unknown>>().mockResolvedValue({
          active: true,
          telegramId: allowed ? '123456789' : '999',
        }),
      },
    } as unknown as Database;
    const budget = {
      reserve: jest.fn<AiBudget['reserve']>().mockResolvedValue('reservation'),
      reconcile: jest.fn<AiBudget['reconcile']>().mockResolvedValue(undefined),
    };
    const provider = {
      interpret: jest.fn<LlmProvider['interpret']>().mockResolvedValue({
        proposal: {
          kind: 'task',
          args: {
            title: 'Read docs',
            description: null,
            dueExpression: 'tomorrow',
          },
        },
        inputTokens: 100,
        outputTokens: 50,
      }),
    };
    return {
      service: new Orchestrator(
        config,
        db,
        new Authorization(config),
        budget as unknown as AiBudget,
        provider,
      ),
      provider,
      budget,
    };
  }
  test('valid task proposes a date-only action', async () => {
    const { service } = setup();
    const result = await service.prepare(
      ctx,
      'Add a task to read docs tomorrow',
    );
    expect(result.kind).toBe('create');
    if (result.kind === 'create') expect(result.deadline.dueKind).toBe('DATE');
  });
  test('unauthorized owner causes no AI call or reservation', async () => {
    const { service, provider, budget } = setup(true, false);
    await expect(service.prepare(ctx, 'read docs')).rejects.toThrow(
      'FORBIDDEN',
    );
    expect(provider.interpret).not.toHaveBeenCalled();
    expect(budget.reserve).not.toHaveBeenCalled();
  });
  test('disabled AI explains command fallback', async () => {
    const { service, provider } = setup(false);
    expect(await service.prepare(ctx, 'read docs')).toEqual(
      expect.objectContaining({
        kind: 'reply',
        text: expect.stringContaining('/addtask'),
      }),
    );
    expect(provider.interpret).not.toHaveBeenCalled();
  });
  test('malicious owner argument cannot pass schema', async () => {
    const { service, provider } = setup();
    provider.interpret.mockResolvedValue({
      proposal: {
        kind: 'task',
        args: {
          title: 'valid',
          description: null,
          dueExpression: null,
          ownerId: 'victim',
        },
      },
    });
    await expect(service.prepare(ctx, 'Add task valid')).rejects.toThrow(
      'INVALID_TOOL_ARGS',
    );
  });
  test('model cannot invent date phrases', async () => {
    const { service } = setup();
    await expect(
      service.prepare(ctx, 'Add a task to read docs'),
    ).rejects.toThrow('INVENTED_DATE');
  });
  test('research tools only accept facts from the owner request and retired searchVacancies is rejected', async () => {
    const { service, provider } = setup();
    provider.interpret.mockResolvedValue({
      proposal: {
        kind: 'tool',
        name: 'saveResearch',
        args: { url: 'https://example.com/real', note: 'great article' },
      },
    });
    expect(
      (
        await service.prepare(
          ctx,
          'Save https://example.com/real great article',
        )
      ).kind,
    ).toBe('tool');
    await expect(
      service.prepare(ctx, 'Save this link https://example.com/other'),
    ).rejects.toThrow('REFERENCE_REQUIRED');
    provider.interpret.mockResolvedValue({
      proposal: {
        kind: 'tool',
        name: 'searchVacancies' as never,
        args: { query: 'senior developer' },
      },
    });
    await expect(
      service.prepare(ctx, 'Find senior developer jobs'),
    ).rejects.toThrow('INVALID_TOOL_ARGS');
  });
  test('a compound proposal cannot invent task or note text', async () => {
    const { service, provider } = setup();
    provider.interpret.mockResolvedValue({
      proposal: {
        kind: 'tool',
        name: 'proposeTaskAndNote',
        args: { task: 'review contract', note: 'Vendor may delay' },
      },
    });
    expect(
      (
        await service.prepare(
          ctx,
          'Create task review contract and save note Vendor may delay',
        )
      ).kind,
    ).toBe('tool');
    await expect(
      service.prepare(
        ctx,
        'Create task review contract and save note Vendor is ready',
      ),
    ).rejects.toThrow('PLAN_CONTENT_CHANGED');
  });
  test('ambiguous date becomes pending clarification', async () => {
    const { service, provider } = setup();
    provider.interpret.mockResolvedValue({
      proposal: {
        kind: 'task',
        args: {
          title: 'Read docs',
          description: null,
          dueExpression: 'next week',
        },
      },
    });
    expect(await service.prepare(ctx, 'Read docs next week')).toEqual(
      expect.objectContaining({ kind: 'pending' }),
    );
  });
  test('non-task response never creates a task', async () => {
    const { service, provider } = setup();
    provider.interpret.mockResolvedValue({ proposal: { kind: 'clarify' } });
    expect((await service.prepare(ctx, 'Hello')).kind).toBe('reply');
  });
  test('provider outage becomes friendly command fallback', async () => {
    const { service, provider } = setup();
    provider.interpret.mockRejectedValue(new Error('network failed'));
    await expect(service.prepare(ctx, 'read docs')).rejects.toMatchObject({
      code: 'AI_UNAVAILABLE',
      friendly: expect.stringContaining('/addtask'),
    });
  });
  test('transient failure retries once with a second budget reservation', async () => {
    const { service, provider, budget } = setup();
    provider.interpret.mockRejectedValueOnce({ status: 429 });
    await service.prepare(ctx, 'Read docs tomorrow');
    expect(provider.interpret).toHaveBeenCalledTimes(2);
    expect(budget.reserve).toHaveBeenCalledTimes(2);
  });
  test('reopenTask and editTask require owner-referenced numbers and exact titles', async () => {
    const { service, provider } = setup();
    provider.interpret.mockResolvedValue({
      proposal: {
        kind: 'tool',
        name: 'reopenTask',
        args: { number: 3 },
      },
    });
    expect(await service.prepare(ctx, 'Reopen task #3')).toEqual({
      kind: 'tool',
      action: { name: 'reopenTask', args: { number: 3 } },
    });
    await expect(service.prepare(ctx, 'Reopen my last task')).rejects.toThrow(
      'REFERENCE_REQUIRED',
    );

    provider.interpret.mockResolvedValue({
      proposal: {
        kind: 'tool',
        name: 'editTask',
        args: { number: 2, title: 'Pay electricity bill' },
      },
    });
    expect(
      await service.prepare(ctx, 'Rename task 2 to Pay electricity bill'),
    ).toEqual({
      kind: 'tool',
      action: {
        name: 'editTask',
        args: { number: 2, title: 'Pay electricity bill' },
      },
    });
    await expect(
      service.prepare(ctx, 'Rename that task to Pay electricity bill'),
    ).rejects.toThrow('REFERENCE_REQUIRED');
    await expect(
      service.prepare(ctx, 'Rename task 2 to Pay water bill'),
    ).rejects.toThrow('TASK_CONTENT_CHANGED');
  });
  test('budget refusal prevents provider request', async () => {
    const { service, provider, budget } = setup();
    budget.reserve.mockRejectedValue(new Error('AI_BUDGET'));
    await expect(service.prepare(ctx, 'read docs')).rejects.toThrow(
      'AI_BUDGET',
    );
    expect(provider.interpret).not.toHaveBeenCalled();
  });
});
