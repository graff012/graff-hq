import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma, Note } from '../generated/prisma/client.js';
import { Authorization } from '../auth/auth.js';
import { UserError } from '../common/errors.js';
import { safeText, type RequestContext } from '../tasks/contracts.js';
import { toolSchemas } from '../tools/catalog.js';

const noteContentSchema = z.string().trim().min(1).max(4000).refine(safeText);

export function noteTitle(content: string): string {
  const firstLine =
    content
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? '';
  let result = '';
  for (const character of firstLine) {
    if (result.length + character.length > 200) break;
    result += character;
  }
  return result || 'Note';
}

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

  async edit(
    tx: Prisma.TransactionClient,
    ownerId: string,
    number: number,
    content: string,
  ): Promise<Note> {
    await this.auth.requireOwner(tx, ownerId);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647)
      throw new UserError(
        'INVALID_ID',
        'Use /editnote <note-number> <new text>.',
      );
    const parsed = noteContentSchema.safeParse(content);
    if (!parsed.success)
      throw new UserError(
        'INVALID_NOTE',
        'Note content must be 1–4,000 characters.',
      );
    const note = await tx.note.findUnique({
      where: { ownerId_number: { ownerId, number } },
    });
    if (!note)
      throw new UserError(
        'NOT_FOUND',
        'Note not found. Use /notes to see your note numbers.',
      );
    return tx.note.update({
      where: { id: note.id },
      data: { title: noteTitle(parsed.data), content: parsed.data },
    });
  }

  async append(
    tx: Prisma.TransactionClient,
    ownerId: string,
    number: number,
    addition: string,
  ): Promise<Note> {
    await this.auth.requireOwner(tx, ownerId);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647)
      throw new UserError(
        'INVALID_ID',
        'Use /appendnote <note-number> <text>.',
      );
    const parsed = noteContentSchema.safeParse(addition);
    if (!parsed.success)
      throw new UserError(
        'INVALID_NOTE',
        'Appended text must be 1–4,000 characters.',
      );
    const note = await tx.note.findUnique({
      where: { ownerId_number: { ownerId, number } },
    });
    if (!note)
      throw new UserError(
        'NOT_FOUND',
        'Note not found. Use /notes to see your note numbers.',
      );
    const combined = `${note.content}\n${parsed.data}`;
    if (combined.length > 4000)
      throw new UserError(
        'NOTE_TOO_LONG',
        'Appending would exceed the 4,000-character note limit.',
      );
    return tx.note.update({
      where: { id: note.id },
      data: { content: combined },
    });
  }

  async delete(
    tx: Prisma.TransactionClient,
    ownerId: string,
    number: number,
  ): Promise<Note> {
    await this.auth.requireOwner(tx, ownerId);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647)
      throw new UserError(
        'INVALID_ID',
        'Use /deletenote <note-number> from /notes.',
      );
    const note = await tx.note.findUnique({
      where: { ownerId_number: { ownerId, number } },
    });
    if (!note)
      throw new UserError(
        'NOT_FOUND',
        'Note not found. Use /notes to see your note numbers.',
      );
    return tx.note.delete({ where: { id: note.id } });
  }
}
