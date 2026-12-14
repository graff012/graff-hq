import { Injectable, Module } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma, Task } from '../generated/prisma/client.js';
import { Authorization } from '../auth/auth.js';
import { UserError } from '../common/errors.js';
import { DateTime } from 'luxon';
import {
  createTaskSchema,
  safeText,
  type Deadline,
  type RequestContext,
} from './contracts.js';

const editTitleSchema = z.string().trim().min(1).max(300).refine(safeText);

@Injectable()
export class TaskService {
  constructor(private readonly auth: Authorization) {}
  async create(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    input: unknown,
    deadline: Deadline,
  ): Promise<Task> {
    await this.auth.requireOwner(tx, ctx.ownerId);
    const parsed = createTaskSchema.safeParse(input);
    if (!parsed.success)
      throw new UserError(
        'INVALID_TASK',
        'Task title must be 1–300 characters; description at most 2,000.',
      );
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ctx.ownerId}))`;
    const existing = await tx.task.findUnique({
      where: { sourceKey: ctx.sourceKey },
    });
    if (existing) {
      if (existing.ownerId !== ctx.ownerId)
        throw new UserError('FORBIDDEN', 'Access is disabled.');
      return existing;
    }
    const owner = await tx.user.update({
      where: { id: ctx.ownerId },
      data: { taskCounter: { increment: 1 } },
    });
    return tx.task.create({
      data: {
        ownerId: ctx.ownerId,
        number: owner.taskCounter,
        title: parsed.data.title,
        description: parsed.data.description,
        sourceKey: ctx.sourceKey,
        ...deadline,
      },
    });
  }
  async list(
    tx: Prisma.TransactionClient,
    ownerId: string,
    page = 1,
    filters: {
      status?: 'open' | 'done' | 'all';
      query?: string | null;
      due?: 'any' | 'today' | 'tomorrow' | 'overdue' | 'week';
      timezone?: string;
      now?: Date;
    } = {},
  ): Promise<Task[]> {
    await this.auth.requireOwner(tx, ownerId);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000)
      throw new UserError(
        'INVALID_PAGE',
        'Use /tasks or /tasks <page>, starting at 1.',
      );
    const where: Prisma.TaskWhereInput = { ownerId };
    if (filters.status !== 'all')
      where.status = filters.status === 'done' ? 'DONE' : 'OPEN';
    if (filters.query)
      where.title = { contains: filters.query, mode: 'insensitive' };
    if (filters.due && filters.due !== 'any') {
      const now = DateTime.fromJSDate(filters.now ?? new Date(), {
        zone: filters.timezone ?? 'Asia/Tashkent',
      });
      let start = now.startOf('day');
      let end = start.plus({ days: 1 });
      if (filters.due === 'tomorrow') {
        start = end;
        end = start.plus({ days: 1 });
      }
      if (filters.due === 'week') {
        start = now.startOf('week');
        end = start.plus({ weeks: 1 });
      }
      const calendar = (day: DateTime) =>
        new Date(`${day.toISODate()}T00:00:00Z`);
      where.OR =
        filters.due === 'overdue'
          ? [
              {
                dueKind: 'DATE',
                dueDate: { lt: calendar(now.startOf('day')) },
              },
              { dueKind: 'TIME', dueAt: { lt: now.toJSDate() } },
            ]
          : [
              {
                dueKind: 'DATE',
                dueDate: { gte: calendar(start), lt: calendar(end) },
              },
              {
                dueKind: 'TIME',
                dueAt: {
                  gte: start.toUTC().toJSDate(),
                  lt: end.toUTC().toJSDate(),
                },
              },
            ];
    }
    return tx.task.findMany({
      where,
      orderBy: { number: 'asc' },
      skip: (page - 1) * 10,
      take: 11,
    });
  }
  async complete(
    tx: Prisma.TransactionClient,
    ownerId: string,
    number: number,
  ): Promise<Task> {
    await this.auth.requireOwner(tx, ownerId);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647)
      throw new UserError('INVALID_ID', 'Use /done <task-number> from /tasks.');
    const task = await tx.task.findUnique({
      where: { ownerId_number: { ownerId, number } },
    });
    if (!task)
      throw new UserError(
        'NOT_FOUND',
        'Task not found. Use /tasks to see your task numbers.',
      );
    return tx.task.update({ where: { id: task.id }, data: { status: 'DONE' } });
  }

  async completeByTitle(
    tx: Prisma.TransactionClient,
    ownerId: string,
    title: string,
  ): Promise<Task> {
    await this.auth.requireOwner(tx, ownerId);
    const exact = await tx.task.findMany({
      where: {
        ownerId,
        status: 'OPEN',
        title: { equals: title, mode: 'insensitive' },
      },
      take: 2,
    });
    const matches = exact.length
      ? exact
      : await tx.task.findMany({
          where: {
            ownerId,
            status: 'OPEN',
            title: { contains: title, mode: 'insensitive' },
          },
          take: 2,
        });
    if (!matches.length)
      throw new UserError(
        'NOT_FOUND',
        'No matching open task. Use /tasks to see task numbers.',
      );
    if (matches.length > 1)
      throw new UserError(
        'AMBIGUOUS_TASK',
        'Several tasks match. Please use /done <number> to choose one.',
      );
    return this.complete(tx, ownerId, matches[0]!.number);
  }

  async reopen(
    tx: Prisma.TransactionClient,
    ownerId: string,
    number: number,
  ): Promise<Task> {
    await this.auth.requireOwner(tx, ownerId);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647)
      throw new UserError(
        'INVALID_ID',
        'Use /reopen <task-number> from /tasks done.',
      );
    const task = await tx.task.findUnique({
      where: { ownerId_number: { ownerId, number } },
    });
    if (!task)
      throw new UserError(
        'NOT_FOUND',
        'Task not found. Use /tasks all to see your task numbers.',
      );
    return tx.task.update({ where: { id: task.id }, data: { status: 'OPEN' } });
  }

  async editTitle(
    tx: Prisma.TransactionClient,
    ownerId: string,
    number: number,
    title: string,
  ): Promise<Task> {
    await this.auth.requireOwner(tx, ownerId);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647)
      throw new UserError(
        'INVALID_ID',
        'Use /edittask <task-number> <new title>.',
      );
    const parsed = editTitleSchema.safeParse(title);
    if (!parsed.success)
      throw new UserError(
        'INVALID_TASK',
        'Task title must be 1–300 characters.',
      );
    const task = await tx.task.findUnique({
      where: { ownerId_number: { ownerId, number } },
    });
    if (!task)
      throw new UserError(
        'NOT_FOUND',
        'Task not found. Use /tasks all to see your task numbers.',
      );
    return tx.task.update({
      where: { id: task.id },
      data: { title: parsed.data },
    });
  }

  async editDue(
    tx: Prisma.TransactionClient,
    ownerId: string,
    number: number,
    deadline: Deadline,
  ): Promise<Task> {
    await this.auth.requireOwner(tx, ownerId);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647)
      throw new UserError(
        'INVALID_ID',
        'Use /editdue <task-number> <date|none>.',
      );
    const task = await tx.task.findUnique({
      where: { ownerId_number: { ownerId, number } },
    });
    if (!task)
      throw new UserError(
        'NOT_FOUND',
        'Task not found. Use /tasks all to see your task numbers.',
      );
    return tx.task.update({
      where: { id: task.id },
      data: {
        dueKind: deadline.dueKind,
        dueDate: deadline.dueDate,
        dueAt: deadline.dueAt,
        dueTimezone: deadline.dueTimezone,
      },
    });
  }

  async delete(
    tx: Prisma.TransactionClient,
    ownerId: string,
    number: number,
  ): Promise<Task> {
    await this.auth.requireOwner(tx, ownerId);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647)
      throw new UserError(
        'INVALID_ID',
        'Use /deletetask <task-number> from /tasks all.',
      );
    const task = await tx.task.findUnique({
      where: { ownerId_number: { ownerId, number } },
    });
    if (!task)
      throw new UserError(
        'NOT_FOUND',
        'Task not found. Use /tasks all to see your task numbers.',
      );
    return tx.task.delete({ where: { id: task.id } });
  }
}

@Module({ providers: [TaskService], exports: [TaskService] })
export class TasksModule {}
