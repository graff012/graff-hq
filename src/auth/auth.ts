import { Global, Injectable, Module } from '@nestjs/common';
import { AppConfig } from '../config/config.js';
import { UserError } from '../common/errors.js';
import type { Prisma } from '../generated/prisma/client.js';

@Injectable()
export class Authorization {
  constructor(private readonly config: AppConfig) {}
  permits(telegramId: string, chatType = 'private'): boolean {
    return (
      chatType === 'private' &&
      this.config.values.TELEGRAM_ALLOWED_USER_IDS.includes(telegramId)
    );
  }
  async requireOwner(
    tx: Prisma.TransactionClient,
    ownerId: string,
  ): Promise<void> {
    const owner = await tx.user.findUnique({ where: { id: ownerId } });
    if (!owner?.active || !this.permits(owner.telegramId))
      throw new UserError('FORBIDDEN', 'Access is disabled.');
  }
}

@Global()
@Module({ providers: [Authorization], exports: [Authorization] })
export class AuthModule {}
