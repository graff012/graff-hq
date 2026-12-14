import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { Database } from '../database/database.js';

@Injectable()
export class Retention {
  constructor(private readonly db: Database) {}
  async clean(now = new Date()): Promise<void> {
    const cutoff = new Date(now.getTime() - 7 * 86400000);
    await this.db.$transaction(async (tx) => {
      await tx.telegramUpdate.updateMany({
        where: { createdAt: { lt: cutoff }, text: { not: null } },
        data: { text: null },
      });
      await tx.telegramUpdate.updateMany({
        where: {
          createdAt: { lt: cutoff },
          status: { in: ['PENDING', 'PROCESSING'] },
        },
        data: {
          status: 'FAILED',
          errorCode: 'RETENTION_EXPIRED',
          leaseToken: null,
          leaseUntil: null,
        },
      });
      // Alert cancellation/finalization locks notice before its outbound row.
      await tx.careerAlertNotice.updateMany({
        where: { createdAt: { lt: cutoff }, text: { not: null } },
        data: { text: null },
      });
      await tx.careerAlertNotice.updateMany({
        where: { createdAt: { lt: cutoff }, status: 'PENDING' },
        data: { status: 'FAILED' },
      });
      await tx.outboundMessage.updateMany({
        where: { createdAt: { lt: cutoff } },
        data: { text: null, buttons: Prisma.DbNull },
      });
      await tx.outboundMessage.updateMany({
        where: {
          createdAt: { lt: cutoff },
          status: { in: ['PENDING', 'PROCESSING'] },
        },
        data: {
          status: 'FAILED',
          errorCode: 'RETENTION_EXPIRED',
          leaseToken: null,
          leaseUntil: null,
        },
      });
      await tx.pendingAction.deleteMany({ where: { expiresAt: { lt: now } } });
      await tx.reminder.updateMany({
        where: {
          status: 'READY',
          outbound: {
            some: { status: 'FAILED' },
            none: { status: { in: ['PENDING', 'PROCESSING'] } },
          },
        },
        data: { status: 'FAILED' },
      });
      await tx.executionRecord.deleteMany({
        where: { createdAt: { lt: new Date(now.getTime() - 30 * 86400000) } },
      });
      // Preserve the whole current billing month, even on its 31st day.
      await tx.aiUsage.deleteMany({
        where: {
          period: { not: now.toISOString().slice(0, 7) },
          createdAt: { lt: new Date(now.getTime() - 30 * 86400000) },
        },
      });
    });
  }
}
