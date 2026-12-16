import { Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Database } from '../database/database.js';
import { Authorization } from '../auth/auth.js';
import { JsonLogger } from '../common/logger.js';
import { UserError } from '../common/errors.js';
import { AppConfig } from '../config/config.js';
import { nextRecurrence } from '../reminders/recurrence.js';
import { CareerAlertService } from '../career/alerts.js';
import { parseInlineButtons, type InlineButtonRows } from './buttons.js';

@Injectable()
export class Outbox {
  constructor(
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly logger: JsonLogger,
    @Optional() private readonly config?: AppConfig,
    @Optional() private readonly careerAlerts?: CareerAlertService,
  ) {}
  async deliverOne(
    botId: string,
    send: (
      chatId: string,
      text: string,
      buttons?: InlineButtonRows,
    ) => Promise<unknown>,
  ): Promise<boolean> {
    const token = randomUUID();
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      UPDATE "OutboundMessage" SET "status" = 'PROCESSING', "leaseToken" = ${token},
        "leaseUntil" = NOW() + INTERVAL '120 seconds', "attempts" = "attempts" + 1
      WHERE "id" = (SELECT "id" FROM "OutboundMessage" WHERE "botId" = ${botId}
        AND "nextAttemptAt" <= NOW()
        AND (${this.config?.values.REMINDERS_ENABLED ?? true} OR "reminderId" IS NULL)
        AND ("status" = 'PENDING' OR ("status" = 'PROCESSING' AND "leaseUntil" < NOW()))
        ORDER BY "createdAt", "operationKey" FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING "id"`;
    if (!rows[0]) return false;
    const message = await this.db.outboundMessage.findUniqueOrThrow({
      where: { id: rows[0].id },
    });
    try {
      await this.auth.requireOwner(this.db, message.ownerId);
      if (
        message.careerAlertNoticeId &&
        (!this.careerAlerts ||
          !(await this.careerAlerts.permitsDelivery(
            this.db,
            message.careerAlertNoticeId,
            message.ownerId,
            botId,
          )))
      )
        throw new UserError('FORBIDDEN', 'Job alert is no longer active.');
      if (message.reminderId) {
        const reminder = await this.db.reminder.findUnique({
          where: { id: message.reminderId },
          select: { status: true },
        });
        if (!reminder || reminder.status === 'CANCELLED')
          throw new UserError('FORBIDDEN', 'Reminder was cancelled.');
      }
      if (this.config && message.operationKey.startsWith('hh-alert:')) {
        if (!this.config.values.HH_ALERTS_ENABLED)
          throw new UserError(
            'FORBIDDEN',
            'HH email alerts were disabled before delivery.',
          );
        const owner = await this.db.user.findUniqueOrThrow({
          where: { id: message.ownerId },
          select: { telegramId: true },
        });
        if (owner.telegramId !== this.config.workOwnerTelegramId)
          throw new UserError(
            'FORBIDDEN',
            'Work access was disabled before delivery.',
          );
      }
      if (this.config && message.operationKey.startsWith('op-alert:')) {
        if (!this.config.values.OPERATOR_ALERTS_ENABLED)
          throw new UserError(
            'FORBIDDEN',
            'Operator alerts were disabled before delivery.',
          );
        const owner = await this.db.user.findUniqueOrThrow({
          where: { id: message.ownerId },
          select: { telegramId: true },
        });
        if (owner.telegramId !== this.config.workOwnerTelegramId)
          throw new UserError(
            'FORBIDDEN',
            'Work access was disabled before delivery.',
          );
      }
      if (this.config && message.operationKey.startsWith('mtproto:')) {
        if (!this.config.values.MTPROTO_ENABLED)
          throw new UserError(
            'FORBIDDEN',
            'MTProto channel ingestion was disabled before delivery.',
          );
        const owner = await this.db.user.findUniqueOrThrow({
          where: { id: message.ownerId },
          select: { telegramId: true },
        });
        if (owner.telegramId !== this.config.workOwnerTelegramId)
          throw new UserError(
            'FORBIDDEN',
            'Work access was disabled before delivery.',
          );
      }
      // Re-check the work owner at delivery time as configuration may have
      // changed since the source snapshot was prepared.
      const request = /^(.*):reply:\d+$/.exec(message.operationKey);
      if (this.config && request) {
        const execution = await this.db.executionRecord.findUnique({
          where: { requestId: request[1]! },
          select: { operation: true },
        });
        if (
          execution &&
          [
            'getWorkOverview',
            'getWorkBriefing',
            'connectionStatus',
            'searchX',
            'mtprotoChannelsSync',
            'mtprotoMessaging',
            'scheduledMorningBriefing',
            'scheduledEveningBriefing',
          ].includes(execution.operation)
        ) {
          const owner = await this.db.user.findUniqueOrThrow({
            where: { id: message.ownerId },
            select: { telegramId: true },
          });
          if (owner.telegramId !== this.config.workOwnerTelegramId)
            throw new UserError(
              'FORBIDDEN',
              'Work access was disabled before delivery.',
            );
          if (
            (execution.operation === 'mtprotoChannelsSync' ||
              execution.operation === 'mtprotoMessaging') &&
            !this.config.values.MTPROTO_ENABLED
          )
            throw new UserError(
              'FORBIDDEN',
              'MTProto access was disabled before delivery.',
            );
          if (
            execution.operation === 'searchX' &&
            !this.config.values.XAI_SEARCH_ENABLED
          )
            throw new UserError(
              'FORBIDDEN',
              'X Search was disabled before delivery.',
            );
          if (
            (execution.operation === 'scheduledMorningBriefing' &&
              this.config.values.SCHEDULED_BRIEFINGS === 'off') ||
            (execution.operation === 'scheduledEveningBriefing' &&
              this.config.values.SCHEDULED_BRIEFINGS !== 'both')
          )
            throw new UserError(
              'FORBIDDEN',
              'Scheduled briefings are disabled.',
            );
          if (
            execution.operation.startsWith('scheduled') &&
            Date.now() - message.createdAt.getTime() >= 2 * 60 * 60 * 1000
          )
            throw new UserError('FORBIDDEN', 'Scheduled briefing expired.');
        }
        if (execution && execution.operation === 'todoReminder') {
          const owner = await this.db.user.findUniqueOrThrow({
            where: { id: message.ownerId },
            select: { telegramId: true },
          });
          if (owner.telegramId !== this.config.workOwnerTelegramId)
            throw new UserError(
              'FORBIDDEN',
              'Work access was disabled before delivery.',
            );
          if (!this.config.values.TODO_REMINDER_ENABLED)
            throw new UserError('FORBIDDEN', 'Todo reminders are disabled.');
          if (Date.now() - message.createdAt.getTime() >= 2 * 60 * 60 * 1000)
            throw new UserError('FORBIDDEN', 'Todo reminder expired.');
        }
      }
      if (!message.text) throw new Error('EXPIRED_REPLY');
      await send(
        message.chatId,
        message.text,
        parseInlineButtons(message.buttons),
      );
      await this.setResult(
        message.id,
        token,
        message.reminderId,
        message.careerAlertNoticeId,
        {
          status: 'SUCCEEDED',
          leaseToken: null,
          leaseUntil: null,
        },
      );
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'error_code' in error
          ? Number(error.error_code)
          : 0;
      const retryAfter =
        error && typeof error === 'object' && 'parameters' in error
          ? Number(
              (error.parameters as { retry_after?: number }).retry_after ?? 0,
            )
          : 0;
      const permanent =
        code === 400 ||
        code === 401 ||
        code === 403 ||
        !message.text ||
        (error instanceof UserError && error.code === 'FORBIDDEN');
      await this.setResult(
        message.id,
        token,
        message.reminderId,
        message.careerAlertNoticeId,
        {
          status:
            permanent || (!message.reminderId && message.attempts >= 5)
              ? 'FAILED'
              : 'PENDING',
          leaseToken: null,
          leaseUntil: null,
          errorCode: permanent ? 'DELIVERY_REJECTED' : 'DELIVERY_UNCERTAIN',
          nextAttemptAt: new Date(
            Date.now() +
              Math.max(
                retryAfter * 1000,
                Math.min(60000, 1000 * 2 ** message.attempts),
              ),
          ),
        },
      );
      this.logger.diagnostic(
        'reply_delivery_failed',
        error,
        message.operationKey,
      );
    }
    return true;
  }

  private async setResult(
    id: string,
    leaseToken: string,
    reminderId: string | null,
    careerAlertNoticeId: string | null,
    data: import('../generated/prisma/client.js').Prisma.OutboundMessageUpdateManyMutationInput,
  ): Promise<void> {
    await this.db.$transaction(async (tx) => {
      // Match cancellation's Reminder -> OutboundMessage lock order.
      if (reminderId)
        await tx.$queryRaw`SELECT "id" FROM "Reminder" WHERE "id" = ${reminderId}::uuid FOR UPDATE`;
      if (careerAlertNoticeId)
        await tx.$queryRaw`SELECT "id" FROM "CareerAlertNotice" WHERE "id" = ${careerAlertNoticeId}::uuid FOR UPDATE`;
      const notice = careerAlertNoticeId
        ? await tx.careerAlertNotice.findUnique({
            where: { id: careerAlertNoticeId },
          })
        : null;
      const reminder = reminderId
        ? await tx.reminder.findUnique({ where: { id: reminderId } })
        : null;
      const effectiveData =
        (reminder?.status === 'CANCELLED' ||
          (careerAlertNoticeId && notice?.status !== 'PENDING')) &&
        data.status !== 'SUCCEEDED'
          ? {
              ...data,
              status: 'FAILED' as const,
              errorCode: careerAlertNoticeId
                ? 'CAREER_ALERT_CANCELLED'
                : 'REMINDER_CANCELLED',
              text: null,
            }
          : data;
      const changed = await tx.outboundMessage.updateMany({
        where: { id, leaseToken, status: 'PROCESSING' },
        data: effectiveData,
      });
      if (
        changed.count &&
        careerAlertNoticeId &&
        (effectiveData.status === 'SUCCEEDED' ||
          effectiveData.status === 'FAILED')
      )
        await tx.careerAlertNotice.updateMany({
          where: { id: careerAlertNoticeId, status: 'PENDING' },
          data: { status: effectiveData.status, text: null },
        });
      if (changed.count && reminderId) {
        if (
          reminder?.recurrence &&
          data.status === 'SUCCEEDED' &&
          reminder.status !== 'CANCELLED'
        ) {
          if (
            (reminder.recurrence !== 'DAILY' &&
              reminder.recurrence !== 'WEEKLY') ||
            reminder.recurrenceHour === null ||
            reminder.recurrenceMinute === null
          )
            throw new Error('INVALID_RECURRENCE_DATA');
          const dueAt = nextRecurrence(reminder.dueAt, reminder.timezone, {
            recurrence: reminder.recurrence,
            recurrenceHour: reminder.recurrenceHour,
            recurrenceMinute: reminder.recurrenceMinute,
          });
          await tx.reminder.update({
            where: { id: reminderId },
            data: { status: 'SCHEDULED', dueAt },
          });
        } else {
          await tx.reminder.updateMany({
            where: { id: reminderId, status: { not: 'CANCELLED' } },
            data: {
              status:
                data.status === 'SUCCEEDED'
                  ? 'SENT'
                  : data.status === 'FAILED'
                    ? 'FAILED'
                    : 'READY',
            },
          });
        }
      }
    });
  }
}
