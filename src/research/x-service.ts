import { Injectable } from '@nestjs/common';
import { AppConfig } from '../config/config.js';
import { Database } from '../database/database.js';
import { Authorization } from '../auth/auth.js';
import { UserError } from '../common/errors.js';
import { AiBudget } from '../llm/budget.js';
import type { RequestContext } from '../tasks/contracts.js';
import type { WorkReply } from '../work/types.js';
import { XSearchAdapter } from './x-search.js';

@Injectable()
export class XResearchService {
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly budget: AiBudget,
  ) {}

  private async authorize(ownerId: string): Promise<void> {
    await this.auth.requireOwner(this.db, ownerId);
    const owner = await this.db.user.findUniqueOrThrow({
      where: { id: ownerId },
      select: { telegramId: true },
    });
    if (
      !this.config.workOwnerTelegramId ||
      owner.telegramId !== this.config.workOwnerTelegramId
    )
      throw new UserError(
        'FORBIDDEN',
        'X Search is private to the configured work owner.',
      );
  }

  async prepare(ctx: RequestContext, topic: string): Promise<WorkReply> {
    const config = this.config.values;
    const adapter = new XSearchAdapter({
      enabled: config.XAI_SEARCH_ENABLED,
      apiKey: config.XAI_API_KEY,
      reservationUsd: config.XAI_SEARCH_RESERVE_USD,
      authorizeOwner: (ownerId) => this.authorize(ownerId),
      budget: {
        reserve: (id, amount, provider, model) =>
          this.budget.reserveAmount(id, amount, provider, model, true),
        settle: (id, ticks) => this.budget.settleCostTicks(id, ticks),
        uncertain: (id) => this.budget.finishAmount(id, false),
      },
    });
    const result = await adapter.search({
      ownerId: ctx.ownerId,
      requestId: `${ctx.requestId}:xsearch`,
      topic,
    });
    const text = result.citations.length
      ? `X Search — provider-cited posts (search requested for the last seven days)\n${result.citations.join('\n')}\n\nThese links are provider citations; inspect the posts to assess their relevance and accuracy.`
      : 'X Search returned no verifiable cited post links. Try a more specific topic.';
    return { kind: 'work', operation: 'searchX', text };
  }
}
