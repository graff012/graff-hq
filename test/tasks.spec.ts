import { jest } from '@jest/globals';
import type { Prisma } from '../src/generated/prisma/client.js';
import { TaskService } from '../src/tasks/tasks.js';
import { Authorization } from '../src/auth/auth.js';
import { NO_DEADLINE } from '../src/tasks/dates.js';
import { makeConfig } from './helpers.js';

describe('task application service', () => {
  const ctx = {
    ownerId: 'owner',
    sourceKey: 'request:createTask',
    requestId: 'request',
    receivedAt: new Date(),
    timezone: 'Asia/Tashkent',
  };
  function setup() {
    const tx = {
      $executeRaw: jest.fn<() => Promise<unknown>>().mockResolvedValue(1),
      user: {
        findUnique: jest
          .fn<() => Promise<unknown>>()
          .mockResolvedValue({ active: true, telegramId: '123456789' }),
        update: jest
          .fn<() => Promise<unknown>>()
          .mockResolvedValue({ taskCounter: 3 }),
      },
      task: {
        findUnique: jest.fn<() => Promise<unknown>>().mockResolvedValue(null),
        create: jest
          .fn<(args: unknown) => Promise<unknown>>()
          .mockResolvedValue({
            number: 3,
            ownerId: 'owner',
            title: 'Read docs',
          }),
        findMany: jest
          .fn<(args: unknown) => Promise<unknown>>()
          .mockResolvedValue([]),
        update: jest
          .fn<(args: unknown) => Promise<unknown>>()
          .mockResolvedValue({ number: 3, status: 'DONE' }),
      },
    };
    return {
      tx,
      service: new TaskService(new Authorization(makeConfig())),
      client: tx as unknown as Prisma.TransactionClient,
    };
  }
  test('validates and trims before writing owner-scoped data', async () => {
    const { tx, client, service } = setup();
    await service.create(
      client,
      ctx,
      { title: ' Read docs ', description: null, dueExpression: null },
      NO_DEADLINE,
    );
    expect(tx.task.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ownerId: 'owner',
        title: 'Read docs',
        number: 3,
        sourceKey: ctx.sourceKey,
      }),
    });
  });
  test('invalid input does not allocate a counter or insert', async () => {
    const { tx, client, service } = setup();
    await expect(
      service.create(
        client,
        ctx,
        { title: ' ', description: null, dueExpression: null },
        NO_DEADLINE,
      ),
    ).rejects.toThrow('INVALID_TASK');
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
  });
  test('existing source key returns the original task', async () => {
    const { tx, client, service } = setup();
    tx.task.findUnique.mockResolvedValue({ ownerId: ctx.ownerId, number: 1 });
    expect(
      await service.create(
        client,
        ctx,
        { title: 'Read', description: null, dueExpression: null },
        NO_DEADLINE,
      ),
    ).toEqual({ ownerId: ctx.ownerId, number: 1 });
    expect(tx.task.create).not.toHaveBeenCalled();
  });
  test('list always filters by owner', async () => {
    const { tx, client, service } = setup();
    await service.list(client, ctx.ownerId, 2);
    expect(tx.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { ownerId: ctx.ownerId, status: 'OPEN' },
        skip: 10,
        take: 11,
      }),
    );
  });
  test('completion looks up an owner-scoped number', async () => {
    const { tx, client, service } = setup();
    await expect(service.complete(client, ctx.ownerId, 3)).rejects.toThrow(
      'NOT_FOUND',
    );
    expect(tx.task.findUnique).toHaveBeenCalledWith({
      where: { ownerId_number: { ownerId: ctx.ownerId, number: 3 } },
    });
    expect(tx.task.update).not.toHaveBeenCalled();
  });
});
