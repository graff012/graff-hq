import { jest } from '@jest/globals';
import { resolveDeadline } from '../src/tasks/dates.js';
import { reminderTime } from '../src/reminders/reminders.js';
import { redisOptions, ReminderScheduler } from '../src/reminders/scheduler.js';
import {
  toolSchemas,
  validateToolAction,
  TOOL_DEFINITIONS,
} from '../src/tools/catalog.js';
import { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { Authorization } from '../src/auth/auth.js';
import type { Database } from '../src/database/database.js';
import type { AiBudget } from '../src/llm/budget.js';
import type { LlmProvider } from '../src/llm/provider.js';
import type { JsonLogger } from '../src/common/logger.js';
import type { ReminderService } from '../src/reminders/reminders.js';
import { makeConfig } from './helpers.js';

describe('productivity dates and tool policy', () => {
  const receipt = new Date('2026-10-20T15:00:00Z'); // Tuesday, 20:00 in Tashkent
  test.each([
    ['Friday at 9am', '2026-10-23T04:00:00.000Z'],
    ['tomorrow at 12am', '2026-10-20T19:00:00.000Z'],
    ['tomorrow at 12pm', '2026-10-21T07:00:00.000Z'],
    ['next Monday 09:30', '2026-10-26T04:30:00.000Z'],
    ['in 30 minutes', '2026-10-20T15:30:00.000Z'],
    ['in 2 hours', '2026-10-20T17:00:00.000Z'],
  ])('resolves %s deterministically', (expression, expected) => {
    expect(
      reminderTime(expression, receipt, 'Asia/Tashkent', receipt).toISOString(),
    ).toBe(expected);
  });
  test('weekday-only task dates do not acquire an invented time', () => {
    const deadline = resolveDeadline(
      'Friday',
      receipt,
      'Asia/Tashkent',
      receipt,
    );
    expect(deadline.dueDate?.toISOString()).toBe('2026-10-23T00:00:00.000Z');
    expect(deadline.dueAt).toBeNull();
  });
  test('reminders require a time and reject elapsed relative times', () => {
    expect(() =>
      reminderTime('tomorrow', receipt, 'Asia/Tashkent', receipt),
    ).toThrow('REMINDER_TIME_REQUIRED');
    expect(() =>
      reminderTime(
        'in 1 minute',
        receipt,
        'Asia/Tashkent',
        new Date(receipt.getTime() + 120000),
      ),
    ).toThrow('PAST_TIME');
  });
  test('invalid am/pm and unsupported recurrence need clarification', () => {
    expect(() =>
      reminderTime('tomorrow at 13pm', receipt, 'Asia/Tashkent', receipt),
    ).toThrow('INVALID_TIME');
    expect(() =>
      reminderTime('every month at 09:00', receipt, 'Asia/Tashkent', receipt),
    ).toThrow('INVALID_RECURRENCE');
  });
  test('all tools use strict owner-free contracts', () => {
    expect(TOOL_DEFINITIONS).toHaveLength(23);
    expect(validateToolAction('shell', {})).toBeNull();
    expect(
      validateToolAction('searchVacancies', { query: 'TypeScript' }),
    ).toBeNull();
    expect(
      validateToolAction('createNote', {
        title: 'Idea',
        content: 'Safe',
        ownerId: 'victim',
      }),
    ).toBeNull();
    expect(
      toolSchemas.completeTask.safeParse({ number: null, title: null }).success,
    ).toBe(false);
    expect(
      toolSchemas.completeTask.safeParse({ number: 1, title: 'Other' }).success,
    ).toBe(false);
    expect(validateToolAction('cancelReminder', { number: -1 })).toBeNull();
    expect(validateToolAction('reopenTask', { number: 1 })).toEqual({
      name: 'reopenTask',
      args: { number: 1 },
    });
    expect(
      validateToolAction('reopenTask', { number: 1, ownerId: 'victim' }),
    ).toBeNull();
    expect(validateToolAction('reopenTask', { number: 0 })).toBeNull();
    expect(validateToolAction('getBudgetStatus', {})).toEqual({
      name: 'getBudgetStatus',
      args: {},
    });
    expect(validateToolAction('searchKnowledge', { query: 'odoo' })).toEqual({
      name: 'searchKnowledge',
      args: { query: 'odoo' },
    });
    expect(
      validateToolAction('searchKnowledge', {
        query: 'odoo',
        ownerId: 'victim',
      }),
    ).toBeNull();
    expect(
      validateToolAction('askKnowledge', { question: 'what about odoo?' }),
    ).toEqual({
      name: 'askKnowledge',
      args: { question: 'what about odoo?' },
    });
    expect(
      validateToolAction('askKnowledge', {
        question: 'what about odoo?',
        ownerId: 'victim',
      }),
    ).toBeNull();
    expect(
      validateToolAction('getBudgetStatus', { ownerId: 'victim' }),
    ).toBeNull();
    expect(validateToolAction('reopenTask', { number: 2147483648 })).toBeNull();
    expect(
      validateToolAction('editTask', { number: 2, title: 'Updated title' }),
    ).toEqual({
      name: 'editTask',
      args: { number: 2, title: 'Updated title' },
    });
    expect(
      validateToolAction('editTask', {
        number: 2,
        title: 'Updated title',
        ownerId: 'victim',
      }),
    ).toBeNull();
    expect(
      validateToolAction('editTask', { number: -1, title: 'Updated title' }),
    ).toBeNull();
    expect(
      validateToolAction('editTask', { number: 2, title: '   ' }),
    ).toBeNull();
    expect(
      validateToolAction('editTaskDue', {
        number: 2,
        dueExpression: 'tomorrow 14:00',
      }),
    ).toEqual({
      name: 'editTaskDue',
      args: { number: 2, dueExpression: 'tomorrow 14:00' },
    });
    expect(
      validateToolAction('editTaskDue', { number: 2, dueExpression: null }),
    ).toEqual({
      name: 'editTaskDue',
      args: { number: 2, dueExpression: null },
    });
    expect(
      validateToolAction('editTaskDue', {
        number: 2,
        dueExpression: 'tomorrow',
        ownerId: 'victim',
      }),
    ).toBeNull();
    expect(
      validateToolAction('editTaskDue', {
        number: 0,
        dueExpression: 'tomorrow',
      }),
    ).toBeNull();
    expect(
      validateToolAction('appendNote', { number: 3, content: 'Extra line' }),
    ).toEqual({
      name: 'appendNote',
      args: { number: 3, content: 'Extra line' },
    });
    expect(
      validateToolAction('appendNote', {
        number: 3,
        content: 'Extra line',
        ownerId: 'victim',
      }),
    ).toBeNull();
    expect(
      validateToolAction('appendNote', { number: -1, content: 'Extra line' }),
    ).toBeNull();
    expect(
      validateToolAction('proposeDelete', { entity: 'task', number: 1 }),
    ).toEqual({
      name: 'proposeDelete',
      args: { entity: 'task', number: 1 },
    });
    expect(
      validateToolAction('proposeDelete', {
        entity: 'note',
        number: 2,
        ownerId: 'victim',
      }),
    ).toBeNull();
    expect(
      validateToolAction('proposeDelete', { entity: 'reminder', number: 1 }),
    ).toBeNull();
    expect(
      validateToolAction('proposeDelete', { entity: 'task', number: 0 }),
    ).toBeNull();
  });
});

describe('multi-tool orchestration boundaries', () => {
  const ctx = {
    ownerId: 'owner',
    sourceKey: 'req:createTask',
    requestId: 'req',
    receivedAt: new Date(),
    timezone: 'Asia/Tashkent',
  };
  function setup() {
    const config = makeConfig({
      LLM_PROVIDER: 'openai',
      OPENAI_API_KEY: 'test-placeholder',
    });
    const db = {
      user: {
        findUnique: async () => ({ telegramId: '123456789', active: true }),
      },
    } as unknown as Database;
    const provider = { interpret: jest.fn<LlmProvider['interpret']>() };
    const budget = {
      reserve: jest.fn<AiBudget['reserve']>().mockResolvedValue('reservation'),
      reconcile: jest.fn<AiBudget['reconcile']>().mockResolvedValue(undefined),
    } as unknown as AiBudget;
    const logger = { diagnostic: jest.fn() } as unknown as JsonLogger;
    return {
      service: new Orchestrator(
        config,
        db,
        new Authorization(config),
        budget,
        provider,
        logger,
      ),
      provider,
    };
  }
  test('list requests become typed read operations', async () => {
    const { service, provider } = setup();
    provider.interpret.mockResolvedValue({
      proposal: {
        kind: 'tool',
        name: 'listTasks',
        args: { page: 1, status: 'open', due: 'any', query: null },
      },
    });
    expect(await service.prepare(ctx, 'list all my tasks')).toEqual(
      expect.objectContaining({
        kind: 'tool',
        action: expect.objectContaining({ name: 'listTasks' }),
      }),
    );
  });
  test('completion cannot guess a number from missing context', async () => {
    const { service, provider } = setup();
    provider.interpret.mockResolvedValue({
      proposal: {
        kind: 'tool',
        name: 'completeTask',
        args: { number: 3, title: null },
      },
    });
    await expect(service.prepare(ctx, 'mark it done')).rejects.toThrow(
      'TASK_REFERENCE_REQUIRED',
    );
  });
  test('captured note text must exist verbatim in the request', async () => {
    const { service, provider } = setup();
    provider.interpret.mockResolvedValue({
      proposal: {
        kind: 'tool',
        name: 'createNote',
        args: { title: 'Meeting', content: 'Invented meeting' },
      },
    });
    await expect(
      service.prepare(ctx, 'save a note: Review Odoo'),
    ).rejects.toThrow('NOTE_CONTENT_CHANGED');
  });
  test('reminder time cannot be invented by a model', async () => {
    const { service, provider } = setup();
    provider.interpret.mockResolvedValue({
      proposal: {
        kind: 'tool',
        name: 'createReminder',
        args: { message: 'Review Odoo', dueExpression: 'tomorrow 09:00' },
      },
    });
    await expect(
      service.prepare(ctx, 'remind me to Review Odoo'),
    ).rejects.toThrow('INVENTED_DATE');
  });
  test('date-only reminder proposals persist a clarification request', async () => {
    const { service, provider } = setup();
    provider.interpret.mockResolvedValue({
      proposal: {
        kind: 'tool',
        name: 'createReminder',
        args: { message: 'Review Odoo', dueExpression: 'tomorrow' },
      },
    });
    expect(
      (await service.prepare(ctx, 'remind me tomorrow to Review Odoo')).kind,
    ).toBe('pendingReminder');
  });
});

describe('queue connection and reconciliation contracts', () => {
  test('parses Redis credentials and TLS without exposing the URL', () => {
    const options = redisOptions(
      'rediss://user:private%40value@localhost:6380/2',
      true,
    );
    expect(options).toEqual(
      expect.objectContaining({
        host: 'localhost',
        port: 6380,
        username: 'user',
        password: 'private@value',
        db: 2,
        maxRetriesPerRequest: null,
        tls: {},
      }),
    );
    expect(redisOptions('redis://localhost').maxRetriesPerRequest).toBe(1);
    expect(() => redisOptions('https://localhost')).toThrow(
      'INVALID_REDIS_URL',
    );
  });
  test('disabled scheduler does not connect to Redis', async () => {
    const scheduler = new ReminderScheduler(
      makeConfig(),
      {} as Database,
      {} as ReminderService,
      {} as JsonLogger,
    );
    scheduler.onApplicationBootstrap();
    expect(scheduler.readiness).toEqual({ enabled: false, ready: true });
    await scheduler.onModuleDestroy();
  });
  test('reconciliation rebuilds deterministic jobs with ID-only payloads', async () => {
    const dueAt = new Date(Date.now() + 60000);
    const findMany = jest
      .fn<() => Promise<unknown>>()
      .mockResolvedValue([{ id: 'saved-reminder', dueAt }]);
    const db = {
      reminder: { findMany, updateMany: async () => ({ count: 0 }) },
    } as unknown as Database;
    const queue = {
      waitUntilReady: async () => undefined,
      add: jest
        .fn<(...args: unknown[]) => Promise<unknown>>()
        .mockResolvedValue(undefined),
    };
    const scheduler = new ReminderScheduler(
      makeConfig(),
      db,
      {} as ReminderService,
      {} as JsonLogger,
    );
    Object.defineProperty(scheduler, 'queue', { value: queue });
    await scheduler.reconcile();
    expect(queue.add).toHaveBeenCalledWith(
      'deliver',
      { id: 'saved-reminder' },
      expect.objectContaining({
        jobId: 'saved-reminder',
        attempts: 5,
        removeOnComplete: true,
        removeOnFail: true,
      }),
    );
    await scheduler.reconcile();
    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'SCHEDULED' } }),
    );
  });
});
