import { Injectable } from '@nestjs/common';
import { isIP } from 'node:net';
import { z } from 'zod';
import { Authorization } from '../auth/auth.js';
import { UserError } from '../common/errors.js';
import type { Prisma, ResearchItem } from '../generated/prisma/client.js';
import type { RequestContext } from '../tasks/contracts.js';
import { safeText } from '../tasks/contracts.js';
import type { ForwardedResearch } from './forwarded.js';

const addSchema = z
  .object({
    url: z.string().min(1).max(2048),
    note: z.string().trim().max(2000),
  })
  .strict();

const searchSchema = z
  .object({
    query: z.string().trim().max(200),
    page: z.number().int().min(1).max(10000),
    number: z.number().int().min(1).max(2147483647).nullable(),
  })
  .strict();

/** Store links as references only; never fetch or follow these URLs. */
export function validateResearchUrl(raw: string): {
  sourceUrl: string;
  canonicalUrl: string;
  sourceDomain: string;
} {
  const invalid = (): never => {
    throw new UserError(
      'INVALID_RESEARCH_URL',
      'Use a public-looking HTTPS link without credentials, such as https://example.com/article.',
    );
  };
  if (
    !raw ||
    raw.length > 2048 ||
    /\s/.test(raw) ||
    [...raw].some((character) => {
      const code = character.codePointAt(0)!;
      return code < 32 || code === 127;
    })
  )
    return invalid();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return invalid();
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !host.includes('.') ||
    host.length > 253 ||
    isIP(host) ||
    host.startsWith('[') ||
    /(?:^|\.)(?:localhost|local|internal|invalid|test|example)$/.test(host)
  )
    return invalid();
  // Avoid saving obvious API tokens or signed-URL credentials as references.
  for (const name of url.searchParams.keys()) {
    if (
      /^(?:access[_-]?token|api[_-]?key|authorization|password|secret|signature|token|x-amz-.+)$/i.test(
        name,
      )
    )
      return invalid();
  }
  url.hostname = host;
  const sourceUrl = url.href;
  const canonical = new URL(sourceUrl);
  // Remove common click-tracking metadata only; preserve fragment and other
  // query parameters because they may select a distinct passage or source.
  for (const name of [...canonical.searchParams.keys()])
    if (/^(?:utm_.+|fbclid|gclid)$/i.test(name))
      canonical.searchParams.delete(name);
  if (sourceUrl.length > 2048 || canonical.href.length > 2048) return invalid();
  return { sourceUrl, canonicalUrl: canonical.href, sourceDomain: host };
}

@Injectable()
export class ResearchService {
  constructor(private readonly auth: Authorization) {}

  async add(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    input: { url: string; note: string },
  ): Promise<{ item: ResearchItem; created: boolean }> {
    await this.auth.requireOwner(tx, ctx.ownerId);
    const parsed = addSchema.safeParse(input);
    if (!parsed.success)
      throw new UserError(
        'INVALID_RESEARCH',
        'Use /research add <https-url> [your note], up to 2,000 characters.',
      );
    return this.save(tx, ctx, parsed.data, 'MANUAL', null);
  }

  async addForwarded(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    input: ForwardedResearch,
  ): Promise<{ item: ResearchItem; created: boolean }> {
    await this.auth.requireOwner(tx, ctx.ownerId);
    const parsed = addSchema.safeParse({ url: input.url, note: input.excerpt });
    if (
      !parsed.success ||
      !parsed.data.note ||
      !safeText(parsed.data.note) ||
      !/^https:\/\/t\.me\/[a-z0-9_]{4,32}\/[1-9]\d{0,15}$/.test(input.url) ||
      !Number.isSafeInteger(input.publishedAt) ||
      input.publishedAt < 1 ||
      input.publishedAt > 253402300799
    )
      throw new UserError(
        'INVALID_RESEARCH',
        'This forwarded channel post could not be saved.',
      );
    return this.save(
      tx,
      ctx,
      parsed.data,
      'TELEGRAM_CHANNEL',
      new Date(input.publishedAt * 1000),
    );
  }

  private async save(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    input: { url: string; note: string },
    origin: 'MANUAL' | 'TELEGRAM_CHANNEL',
    sourcePublishedAt: Date | null,
  ): Promise<{ item: ResearchItem; created: boolean }> {
    const link = validateResearchUrl(input.url);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ctx.ownerId}))`;
    const sourceKey = `${ctx.requestId}:research`;
    const replay = await tx.researchItem.findUnique({ where: { sourceKey } });
    if (replay) {
      if (replay.ownerId !== ctx.ownerId)
        throw new UserError('FORBIDDEN', 'Access is disabled.');
      return { item: replay, created: false };
    }
    const existing = await tx.researchItem.findUnique({
      where: {
        ownerId_canonicalUrl: {
          ownerId: ctx.ownerId,
          canonicalUrl: link.canonicalUrl,
        },
      },
    });
    if (existing) return { item: existing, created: false };
    const owner = await tx.user.update({
      where: { id: ctx.ownerId },
      data: { researchCounter: { increment: 1 } },
    });
    const item = await tx.researchItem.create({
      data: {
        ownerId: ctx.ownerId,
        number: owner.researchCounter,
        ...link,
        note: input.note,
        origin,
        sourcePublishedAt,
        sourceKey,
      },
    });
    return { item, created: true };
  }

  async search(
    tx: Prisma.TransactionClient,
    ownerId: string,
    input: { query: string; page: number; number: number | null },
  ): Promise<ResearchItem[]> {
    await this.auth.requireOwner(tx, ownerId);
    const parsed = searchSchema.safeParse(input);
    if (!parsed.success)
      throw new UserError(
        'INVALID_RESEARCH_QUERY',
        'Use /research [search], /research view <number>, or /research --page <number> [search].',
      );
    const { query, page, number } = parsed.data;
    return tx.researchItem.findMany({
      where: {
        ownerId,
        ...(number === null ? {} : { number }),
        ...(query
          ? {
              OR: [
                {
                  sourceDomain: {
                    contains: query,
                    mode: 'insensitive' as const,
                  },
                },
                {
                  sourceUrl: { contains: query, mode: 'insensitive' as const },
                },
                { note: { contains: query, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: { number: 'desc' },
      skip: number === null ? (page - 1) * 10 : 0,
      take: number === null ? 11 : 1,
    });
  }
}
