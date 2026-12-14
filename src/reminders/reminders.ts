import { Injectable } from '@nestjs/common';
import { Authorization } from '../auth/auth.js';
import { AppConfig } from '../config/config.js';
import { UserError } from '../common/errors.js';
import { Database } from '../database/database.js';
import type { Prisma, Reminder } from '../generated/prisma/client.js';
import type { RequestContext } from '../tasks/contracts.js';
import { resolveDeadline } from '../tasks/dates.js';
import { toolSchemas } from '../tools/catalog.js';
import { DateTime } from 'luxon';
import { reminderButtons } from '../telegram/buttons.js';
import { parseRecurrence } from './recurrence.js';

export interface ReminderTarget {
  botId: string;
  chatId: string;
}

export function reminderTime(
  expression: string | null,
  receivedAt: Date,
  timezone: string,
  now = new Date(),
): Date {
  const recurring = parseRecurrence(expression, receivedAt, timezone, now);
  if (recurring) return recurring.dueAt;
  const deadline = resolveDeadline(expression, receivedAt, timezone, now);
  if (deadline.dueKind !== 'TIME')
    throw new UserError(
      'REMINDER_TIME_REQUIRED',
      'What time should I remind you? Reply with a date and time, such as tomorrow at 09:00, or in 30 minutes.',
    );
  return deadline.dueAt;
}

@Injectable()
export class ReminderService {
  constructor(
    private readonly auth: Authorization,
    private readonly config: AppConfig,
    private readonly db: Database,
  ) {}

  async create(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    input: unknown,
    target: ReminderTarget,
  ): Promise<Reminder> {
    await this.auth.requireOwner(tx, ctx.ownerId);
    if (!this.config.values.REMINDERS_ENABLED)
      throw new UserError(
        'REMINDERS_DISABLED',
        'Reminder delivery is disabled in this installation.',
      );
    const parsed = toolSchemas.createReminder.safeParse(input);
    if (!parsed.success)
      throw new UserError(
        'INVALID_REMINDER',
        'Use /remind tomorrow 09:00 <message>, or /remind in 30 minutes <message>.',
      );
    const owner = await tx.user.findUniqueOrThrow({
      where: { id: ctx.ownerId },
    });
    if (target.chatId !== owner.telegramId || !target.botId)
      throw new UserError(
        'FORBIDDEN',
        'Reminders can only be sent to your private chat.',
      );
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ctx.ownerId}))`;
    const existing = await tx.reminder.findUnique({
      where: { sourceKey: ctx.sourceKey },
    });
    if (existing) {
      if (existing.ownerId !== ctx.ownerId)
        throw new UserError('FORBIDDEN', 'Access is disabled.');
      return existing;
    }
    const recurring = parseRecurrence(
      parsed.data.dueExpression,
      ctx.receivedAt,
      ctx.timezone,
    );
    const dueAt =
      recurring?.dueAt ??
      reminderTime(parsed.data.dueExpression, ctx.receivedAt, ctx.timezone);
    const updated = await tx.user.update({
      where: { id: ctx.ownerId },
      data: { reminderCounter: { increment: 1 } },
    });
    return tx.reminder.create({
      data: {
        ownerId: ctx.ownerId,
        number: updated.reminderCounter,
        ...target,
        message: parsed.data.message,
        dueAt,
        recurrence: recurring?.recurrence ?? null,
        recurrenceHour: recurring?.recurrenceHour ?? null,
        recurrenceMinute: recurring?.recurrenceMinute ?? null,
        timezone: ctx.timezone,
        sourceKey: ctx.sourceKey,
      },
    });
  }

  async snooze(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    number: number,
    preset: '1h' | 'tmrw9',
    target: ReminderTarget,
  ): Promise<Reminder> {
    await this.auth.requireOwner(tx, ctx.ownerId);
    if (!this.config.values.REMINDERS_ENABLED)
      throw new UserError(
        'REMINDERS_DISABLED',
        'Reminder delivery is disabled in this installation.',
      );
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647)
      throw new UserError(
        'INVALID_REMINDER_ID',
        'Use /snoozereminder <number> <1h|tmrw9>.',
      );
    const owner = await tx.user.findUniqueOrThrow({
      where: { id: ctx.ownerId },
    });
    if (target.chatId !== owner.telegramId || !target.botId)
      throw new UserError(
        'FORBIDDEN',
        'Reminders can only be sent to your private chat.',
      );
    const source = await tx.reminder.findUnique({
      where: { ownerId_number: { ownerId: ctx.ownerId, number } },
    });
    if (!source)
      throw new UserError(
        'NOT_FOUND',
        'Reminder not found. Use /reminders to see your reminder numbers.',
      );
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ctx.ownerId}))`;
    const existing = await tx.reminder.findUnique({
      where: { sourceKey: ctx.sourceKey },
    });
    if (existing) {
      if (existing.ownerId !== ctx.ownerId)
        throw new UserError('FORBIDDEN', 'Access is disabled.');
      return existing;
    }
    const base = DateTime.fromJSDate(ctx.receivedAt, { zone: ctx.timezone });
    const dueAt =
      preset === '1h'
        ? base.plus({ hours: 1 }).toJSDate()
        : base
            .plus({ days: 1 })
            .set({ hour: 9, minute: 0, second: 0, millisecond: 0 })
            .toJSDate();
    const updated = await tx.user.update({
      where: { id: ctx.ownerId },
      data: { reminderCounter: { increment: 1 } },
    });
    return tx.reminder.create({
      data: {
        ownerId: ctx.ownerId,
        number: updated.reminderCounter,
        ...target,
        message: source.message,
        dueAt,
        timezone: ctx.timezone,
        sourceKey: ctx.sourceKey,
      },
    });
  }

  async list(
    tx: Prisma.TransactionClient,
    ownerId: string,
    input: unknown,
  ): Promise<Reminder[]> {
    await this.auth.requireOwner(tx, ownerId);
    const parsed = toolSchemas.listReminders.safeParse(input);
    if (!parsed.success)
      throw new UserError('INVALID_REMINDER_QUERY', 'Use /reminders [page].');
    const { page, status } = parsed.data;
    const where: Prisma.ReminderWhereInput = { ownerId };
    if (status !== 'all')
      where.status = { in: ['SCHEDULED', 'READY', 'FAILED'] };
    return tx.reminder.findMany({
      where,
      orderBy: [{ dueAt: 'asc' }, { number: 'asc' }],
      skip: (page - 1) * 10,
      take: 11,
    });
  }

  async cancel(
    tx: Prisma.TransactionClient,
    ownerId: string,
    number: number,
  ): Promise<Reminder> {
    await this.auth.requireOwner(tx, ownerId);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647)
      throw new UserError(
        'INVALID_REMINDER_ID',
        'Use /cancelreminder <number> from /reminders.',
      );
    const locked = await tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "Reminder" WHERE "ownerId" = ${ownerId}::uuid AND "number" = ${number} FOR UPDATE`;
    if (!locked[0])
      throw new UserError(
        'NOT_FOUND',
        'Reminder not found. Use /reminders to see your reminder numbers.',
      );
    const reminder = await tx.reminder.findUniqueOrThrow({
      where: { id: locked[0].id },
    });
    if (reminder.status === 'CANCELLED') return reminder;
    if (reminder.status === 'SENT')
      throw new UserError(
        'REMINDER_ALREADY_SENT',
        'That reminder has already been delivered.',
      );
    const operationKey = reminder.recurrence
      ? `reminder:${reminder.id}:${reminder.dueAt.toISOString()}`
      : `reminder:${reminder.id}`;
    const messages = await tx.$queryRaw<
      { id: string; status: string }[]
    >`SELECT "id", "status"::text FROM "OutboundMessage" WHERE "reminderId" = ${reminder.id}::uuid AND "operationKey" = ${operationKey} FOR UPDATE`;
    if (
      !reminder.recurrence &&
      messages.some(
        (message) =>
          message.status === 'PROCESSING' || message.status === 'SUCCEEDED',
      )
    )
      throw new UserError(
        'REMINDER_DELIVERY_STARTED',
        'Delivery has already started; I cannot safely cancel this reminder.',
      );
    await tx.outboundMessage.updateMany({
      where: { operationKey, status: { not: 'PROCESSING' } },
      data: {
        status: 'FAILED',
        text: null,
        errorCode: 'REMINDER_CANCELLED',
        leaseToken: null,
        leaseUntil: null,
      },
    });
    return tx.reminder.update({
      where: { id: reminder.id },
      data: { status: 'CANCELLED' },
    });
  }

  /** Queue callbacks produce a durable delivery record, never call Telegram. */
  async materialize(id: string, now = new Date()): Promise<boolean> {
    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
        id,
      )
    )
      throw new UserError('INVALID_JOB', 'Invalid reminder job.');
    return this.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        { id: string }[]
      >`SELECT "id" FROM "Reminder" WHERE "id" = ${id}::uuid FOR UPDATE`;
      if (!locked[0]) return false;
      const reminder = await tx.reminder.findUniqueOrThrow({ where: { id } });
      if (reminder.status !== 'SCHEDULED' || reminder.dueAt > now) return false;
      try {
        await this.auth.requireOwner(tx, reminder.ownerId);
      } catch (error) {
        if (!(error instanceof UserError) || error.code !== 'FORBIDDEN')
          throw error;
        await tx.reminder.update({
          where: { id },
          data: { status: 'CANCELLED' },
        });
        return false;
      }
      const late = now.getTime() - reminder.dueAt.getTime() > 60000;
      const operationKey = reminder.recurrence
        ? `reminder:${id}:${reminder.dueAt.toISOString()}`
        : `reminder:${id}`;
      await tx.outboundMessage.upsert({
        where: { operationKey },
        create: {
          operationKey,
          botId: reminder.botId,
          chatId: reminder.chatId,
          ownerId: reminder.ownerId,
          reminderId: id,
          text: `⏰ Reminder #${reminder.number}: ${reminder.message}\nScheduled for ${DateTime.fromJSDate(reminder.dueAt, { zone: reminder.timezone }).toFormat('yyyy-MM-dd HH:mm')} (${reminder.timezone})${late ? '\nThis reminder is arriving late.' : ''}`,
          buttons: reminderButtons(
            reminder.number,
            Boolean(reminder.recurrence),
          ) as unknown as Prisma.InputJsonValue,
        },
        update: {},
      });
      await tx.reminder.update({ where: { id }, data: { status: 'READY' } });
      return true;
    });
  }
}
