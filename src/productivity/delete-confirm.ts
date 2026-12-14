import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Authorization } from '../auth/auth.js';
import { UserError } from '../common/errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { NoteService } from '../notes/notes.js';
import type { RequestContext } from '../tasks/contracts.js';
import { TaskService } from '../tasks/tasks.js';

const deleteProposalSchema = z.strictObject({
  kind: z.literal('delete-v1'),
  entity: z.enum(['task', 'note']),
  number: z.number().int().min(1).max(2147483647),
  title: z.string().trim().min(1).max(300),
});

type DeleteProposal = z.infer<typeof deleteProposalSchema>;

@Injectable()
export class DeleteConfirmService {
  constructor(
    private readonly auth: Authorization,
    private readonly tasks: TaskService,
    private readonly notes: NoteService,
  ) {}

  async propose(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    entity: 'task' | 'note',
    number: number,
    now = new Date(),
  ): Promise<string> {
    await this.auth.requireOwner(tx, ctx.ownerId);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647)
      throw new UserError(
        'INVALID_ID',
        entity === 'task'
          ? 'Use /deletetask <task-number> from /tasks all.'
          : 'Use /deletenote <note-number> from /notes.',
      );
    const item =
      entity === 'task'
        ? await tx.task.findUnique({
            where: { ownerId_number: { ownerId: ctx.ownerId, number } },
          })
        : await tx.note.findUnique({
            where: { ownerId_number: { ownerId: ctx.ownerId, number } },
          });
    if (!item)
      throw new UserError(
        'NOT_FOUND',
        entity === 'task'
          ? 'Task not found. Use /tasks all to see your task numbers.'
          : 'Note not found. Use /notes to see your note numbers.',
      );
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ctx.ownerId}))`;
    const key = `${ctx.requestId}:delete`;
    const existing = await tx.pendingAction.findUnique({
      where: { ownerId: ctx.ownerId },
    });
    if (existing && existing.expiresAt > now) {
      const current = deleteProposalSchema.safeParse(existing.proposal);
      if (
        existing.sourceKey === key &&
        current.success &&
        current.data.entity === entity &&
        current.data.number === number
      )
        return this.render(existing.id, current.data);
      throw new UserError(
        'DELETE_PENDING',
        'You already have a pending clarification or confirmation. Finish it or use /cancel first.',
      );
    }
    if (existing) await tx.pendingAction.delete({ where: { id: existing.id } });
    const proposalData: DeleteProposal = {
      kind: 'delete-v1',
      entity,
      number,
      title: item.title,
    };
    const pending = await tx.pendingAction.create({
      data: {
        id: randomUUID(),
        ownerId: ctx.ownerId,
        sourceKey: key,
        proposal: proposalData,
        expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      },
    });
    return this.render(pending.id, proposalData);
  }

  private render(id: string, proposal: DeleteProposal): string {
    return `Confirm deleting ${proposal.entity} #${proposal.number}: ${proposal.title}\n\nTo permanently delete it, send /confirmdelete ${id}\nUse /cancel to keep it. This confirmation expires after 24 hours.`;
  }

  async confirm(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    id: string,
    now = new Date(),
  ): Promise<string> {
    await this.auth.requireOwner(tx, ctx.ownerId);
    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
        id,
      )
    )
      throw new UserError(
        'INVALID_DELETE_ID',
        'Use /confirmdelete <confirmation ID> from the review message.',
      );
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ctx.ownerId}))`;
    const row = await tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "PendingAction" WHERE "ownerId" = ${ctx.ownerId}::uuid AND "id" = ${id}::uuid FOR UPDATE`;
    if (!row.length)
      throw new UserError(
        'DELETE_NOT_FOUND',
        'That confirmation is unavailable. Send /deletetask or /deletenote to start again.',
      );
    const pending = await tx.pendingAction.findUniqueOrThrow({ where: { id } });
    if (pending.expiresAt <= now)
      throw new UserError(
        'DELETE_EXPIRED',
        'That confirmation expired. Send /deletetask or /deletenote to start again.',
      );
    const parsed = deleteProposalSchema.safeParse(pending.proposal);
    if (!parsed.success)
      throw new UserError(
        'INVALID_DELETE',
        'This is not a delete confirmation. Finish the pending action or use /cancel.',
      );
    const proposal = parsed.data;
    await tx.$executeRaw`SAVEPOINT delete_confirm`;
    try {
      const deleted =
        proposal.entity === 'task'
          ? await this.tasks.delete(tx, ctx.ownerId, proposal.number)
          : await this.notes.delete(tx, ctx.ownerId, proposal.number);
      await tx.pendingAction.delete({ where: { id } });
      await tx.$executeRaw`RELEASE SAVEPOINT delete_confirm`;
      return `Deleted ${proposal.entity} #${deleted.number}: ${deleted.title}`;
    } catch (error) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT delete_confirm`;
      await tx.$executeRaw`RELEASE SAVEPOINT delete_confirm`;
      throw error;
    }
  }
}
