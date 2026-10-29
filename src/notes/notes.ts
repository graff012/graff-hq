import { Injectable } from '@nestjs/common';
import type { Prisma, Note } from '../generated/prisma/client.js';
import { Authorization } from '../auth/auth.js';
import { UserError } from '../common/errors.js';
import type { RequestContext } from '../tasks/contracts.js';
import { toolSchemas } from '../tools/catalog.js';

@Injectable()
export class NoteService {
  constructor(private readonly auth: Authorization) {}

  async create(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    input: unknown,
  ): Promise<Note> {
    await this.auth.requireOwner(tx, ctx.ownerId);
    const parsed = toolSchemas.createNote.safeParse(input);
    if (!parsed.success)
      throw new UserError(
        'INVALID_NOTE',
        'Use /note <text>, up to 4,000 characters.',
      );
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ctx.ownerId}))`;
    const existing = await tx.note.findUnique({
      where: { sourceKey: ctx.sourceKey },
    });
    if (existing) {
      if (existing.ownerId !== ctx.ownerId)
        throw new UserError('FORBIDDEN', 'Access is disabled.');
      return existing;
    }
    const owner = await tx.user.update({
      where: { id: ctx.ownerId },
      data: { noteCounter: { increment: 1 } },
    });
    return tx.note.create({
      data: {
        ownerId: ctx.ownerId,
        number: owner.noteCounter,
        ...parsed.data,
        sourceKey: ctx.sourceKey,
      },
    });
  }

  async search(
    tx: Prisma.TransactionClient,
    ownerId: string,
    input: unknown,
  ): Promise<Note[]> {
    await this.auth.requireOwner(tx, ownerId);
    const parsed = toolSchemas.searchNotes.safeParse(input);
    if (!parsed.success)
      throw new UserError(
        'INVALID_NOTE_QUERY',
        'Use /notes [search text] or /viewnote <number>.',
      );
    const { number, query, page } = parsed.data;
    return tx.note.findMany({
      where: {
        ownerId,
        ...(number === null ? {} : { number }),
        ...(query
          ? {
              OR: [
                { title: { contains: query, mode: 'insensitive' as const } },
                { content: { contains: query, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: { number: 'desc' },
      skip: (page - 1) * 10,
      take: number === null ? 11 : 1,
    });
  }
}
