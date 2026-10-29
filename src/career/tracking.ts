import { Injectable } from '@nestjs/common';
import { Authorization } from '../auth/auth.js';
import { UserError } from '../common/errors.js';
import { safeText, type RequestContext } from '../tasks/contracts.js';
import type { Prisma, TrackedJob } from '../generated/prisma/client.js';

const states = ['saved', 'reviewed', 'ignored', 'applied'] as const;
type State = (typeof states)[number];

export function vacancyReference(value: string): { id: string; url: string } {
  const invalid = () =>
    new UserError(
      'INVALID_JOB_URL',
      'Use a public HH vacancy link, for example https://hh.uz/vacancy/12345.',
    );
  if (value.length > 2000 || /\s/.test(value)) throw invalid();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid();
  }
  const match = /^\/vacancy\/([1-9]\d{0,19})\/?$/.exec(url.pathname);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !['hh.uz', 'hh.ru'].includes(url.hostname) ||
    !match
  )
    throw invalid();
  return { id: match[1]!, url: `https://${url.hostname}/vacancy/${match[1]}` };
}

@Injectable()
export class CareerTrackingService {
  constructor(private readonly auth: Authorization) {}

  async save(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    link: string,
    note: string,
  ): Promise<string> {
    await this.auth.requireOwner(tx, ctx.ownerId);
    const source = vacancyReference(link);
    if (note.length > 2000 || !safeText(note))
      throw new UserError(
        'INVALID_JOB_NOTE',
        'Keep the note within 2,000 characters.',
      );
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ctx.ownerId}))`;
    const sourceKey = `${ctx.requestId}:trackJob`;
    const replay = await tx.trackedJob.findUnique({ where: { sourceKey } });
    if (replay && replay.ownerId !== ctx.ownerId)
      throw new UserError('FORBIDDEN', 'Access is disabled.');
    const existing =
      replay ??
      (await tx.trackedJob.findUnique({
        where: {
          ownerId_vacancyId: { ownerId: ctx.ownerId, vacancyId: source.id },
        },
      }));
    if (existing)
      return `Already saved job #${existing.number} [${existing.status.toLowerCase()}]\n${existing.sourceUrl}`;
    const owner = await tx.user.update({
      where: { id: ctx.ownerId },
      data: { jobCounter: { increment: 1 } },
    });
    const job = await tx.trackedJob.create({
      data: {
        ownerId: ctx.ownerId,
        number: owner.jobCounter,
        vacancyId: source.id,
        sourceUrl: source.url,
        note: note.trim(),
        sourceKey,
      },
    });
    return `Saved job #${job.number}\n${job.sourceUrl}`;
  }

  async list(
    tx: Prisma.TransactionClient,
    ownerId: string,
    state: State | 'all',
    page: number,
  ): Promise<string> {
    await this.auth.requireOwner(tx, ownerId);
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 10000 ||
      (state !== 'all' && !states.includes(state))
    )
      throw new UserError(
        'INVALID_JOB_QUERY',
        'Use /joblist [saved|reviewed|ignored|applied|all] [page].',
      );
    const rows = await tx.trackedJob.findMany({
      where: {
        ownerId,
        ...(state === 'all' ? {} : { status: state.toUpperCase() }),
      },
      orderBy: { number: 'desc' },
      skip: (page - 1) * 10,
      take: 11,
    });
    if (!rows.length)
      return 'No matching tracked jobs. Save one with /jobsave <HH vacancy link> [note].';
    const render = (job: TrackedJob) =>
      `Job #${job.number} [${job.status.toLowerCase()}]\n${job.sourceUrl}${job.note ? `\nYour note: ${[...job.note].slice(0, 220).join('')}${[...job.note].length > 220 ? '…' : ''}` : ''}`;
    return (
      rows.slice(0, 10).map(render).join('\n\n') +
      (rows.length > 10 ? `\nMore: /joblist ${state} ${page + 1}` : '')
    );
  }

  async status(
    tx: Prisma.TransactionClient,
    ownerId: string,
    number: number,
    state: State,
  ): Promise<string> {
    await this.auth.requireOwner(tx, ownerId);
    if (
      !Number.isSafeInteger(number) ||
      number < 1 ||
      number > 2147483647 ||
      !states.includes(state)
    )
      throw new UserError(
        'INVALID_JOB_STATUS',
        'Use /jobstatus <number> <saved|reviewed|ignored|applied>.',
      );
    const job = await tx.trackedJob.findUnique({
      where: { ownerId_number: { ownerId, number } },
    });
    if (!job)
      throw new UserError(
        'JOB_NOT_FOUND',
        'That tracked job was not found. Use /joblist.',
      );
    await tx.trackedJob.update({
      where: { id: job.id },
      data: { status: state.toUpperCase() },
    });
    return `Job #${number} marked ${state}.${state === 'applied' ? ' This is your record; no application was sent.' : ''}`;
  }
}
