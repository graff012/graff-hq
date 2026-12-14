import { Injectable } from '@nestjs/common';
import { Database } from '../database/database.js';
import { AppConfig } from '../config/config.js';
import { UserError } from '../common/errors.js';
import { JsonLogger } from '../common/logger.js';

export interface BudgetSummary {
  period: string;
  limitUsd: number;
  spentUsd: number;
  remainingUsd: number;
  percentUsed: number;
  requests: number;
  uncertainCount: number;
  activeProvider: string;
  byProvider: { provider: string; amountUsd: number; requests: number }[];
}

@Injectable()
export class AiBudget {
  constructor(
    private readonly db: Database,
    private readonly config: AppConfig,
    private readonly logger: JsonLogger,
  ) {}
  private get rates(): { input: number; output: number; model: string } {
    const v = this.config.values;
    return v.LLM_PROVIDER === 'deepseek'
      ? {
          input: v.DEEPSEEK_INPUT_USD_PER_MILLION,
          output: v.DEEPSEEK_OUTPUT_USD_PER_MILLION,
          model: v.DEEPSEEK_MODEL,
        }
      : {
          input: v.OPENAI_INPUT_USD_PER_MILLION,
          output: v.OPENAI_OUTPUT_USD_PER_MILLION,
          model: v.OPENAI_MODEL,
        };
  }
  async reserve(
    requestId: string,
    text: string,
    system: string,
    maxOutputTokens = this.config.values.LLM_MAX_OUTPUT_TOKENS,
  ): Promise<string> {
    // UTF-8 bytes overestimate ordinary token counts; overhead covers schema and framing.
    const inputBound = Buffer.byteLength(text + system, 'utf8') + 4096;
    const amount =
      (inputBound * this.rates.input + maxOutputTokens * this.rates.output) /
      1e6;
    return this.reserveAmount(
      requestId,
      amount,
      this.config.values.LLM_PROVIDER,
      this.rates.model,
    );
  }
  async reserveAmount(
    requestId: string,
    amount: number,
    provider: string,
    model: string,
    rejectReplay = false,
  ): Promise<string> {
    if (!Number.isFinite(amount) || amount <= 0)
      throw new Error('INVALID_AI_RESERVATION');
    const period = new Date().toISOString().slice(0, 7);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'ai-budget:' + period}))`;
      if (rejectReplay) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'ai-request:' + provider + ':' + requestId}))`;
        if (await tx.aiUsage.findFirst({ where: { requestId, provider } }))
          throw new UserError(
            'AI_REQUEST_ALREADY_ATTEMPTED',
            'This request was already attempted. Send a new request if you want to try again.',
          );
      }
      const total = await tx.aiUsage.aggregate({
        where: { period },
        _sum: { amount: true },
      });
      const spent = Number(total._sum.amount ?? 0);
      if (spent + amount > this.config.values.LLM_MONTHLY_BUDGET_USD)
        throw new UserError(
          'AI_BUDGET',
          'AI budget reached. Use /addtask to create a task without AI.',
        );
      if (spent + amount >= this.config.values.LLM_MONTHLY_BUDGET_USD * 0.8)
        this.logger.warn('ai_budget_above_80_percent', { period });
      const record = await tx.aiUsage.create({
        data: {
          requestId,
          provider,
          model,
          period,
          amount: amount.toFixed(8),
        },
      });
      return record.id;
    });
  }
  async settleCostTicks(id: string, ticks: number): Promise<void> {
    if (!Number.isSafeInteger(ticks) || ticks < 0)
      throw new Error('INVALID_AI_COST');
    // Round up from 1e-10-dollar ticks to the ledger's 1e-8-dollar precision.
    const units = (BigInt(ticks) + 99n) / 100n;
    const whole = units / 100000000n;
    const fractional = (units % 100000000n).toString().padStart(8, '0');
    await this.db.aiUsage.update({
      where: { id },
      data: { status: 'COMPLETE', amount: `${whole}.${fractional}` },
    });
  }
  async finishAmount(id: string, success: boolean): Promise<void> {
    // Keep the conservative reservation when billing data is unknown.
    await this.db.aiUsage.update({
      where: { id },
      data: { status: success ? 'COMPLETE' : 'UNCERTAIN' },
    });
  }
  async reconcile(
    id: string,
    inputTokens?: number,
    outputTokens?: number,
  ): Promise<void> {
    if (inputTokens === undefined || outputTokens === undefined) {
      await this.db.aiUsage.update({
        where: { id },
        data: { status: 'UNCERTAIN' },
      });
      return;
    }
    const amount =
      (inputTokens * this.rates.input + outputTokens * this.rates.output) / 1e6;
    await this.db.aiUsage.update({
      where: { id },
      data: {
        status: 'COMPLETE',
        amount: amount.toFixed(8),
        inputTokens,
        outputTokens,
      },
    });
  }
  async summary(
    period = new Date().toISOString().slice(0, 7),
  ): Promise<BudgetSummary> {
    const [total, uncertainCount, grouped] = await Promise.all([
      this.db.aiUsage.aggregate({
        where: { period },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.db.aiUsage.count({
        where: { period, status: 'UNCERTAIN' },
      }),
      this.db.aiUsage.groupBy({
        by: ['provider'],
        where: { period },
        _sum: { amount: true },
        _count: { _all: true },
        orderBy: { provider: 'asc' },
      }),
    ]);
    const limitUsd = this.config.values.LLM_MONTHLY_BUDGET_USD;
    const spentUsd = Number(total._sum.amount ?? 0);
    const remainingUsd = Math.max(0, limitUsd - spentUsd);
    const percentUsed =
      limitUsd > 0 ? Math.min(999, Math.round((spentUsd / limitUsd) * 100)) : 0;
    return {
      period,
      limitUsd,
      spentUsd,
      remainingUsd,
      percentUsed,
      requests: total._count._all,
      uncertainCount,
      activeProvider: this.config.values.LLM_PROVIDER,
      byProvider: grouped.map((row) => ({
        provider: row.provider,
        amountUsd: Number(row._sum.amount ?? 0),
        requests: row._count._all,
      })),
    };
  }
}
