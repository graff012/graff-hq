import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Authorization } from '../auth/auth.js';
import { UserError } from '../common/errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import { safeText, type RequestContext } from '../tasks/contracts.js';
import { NO_DEADLINE } from '../tasks/dates.js';
import { TaskService } from '../tasks/tasks.js';
import { NoteService } from '../notes/notes.js';
import { toolSchemas } from '../tools/catalog.js';

const planSchema = z.strictObject({
  kind: z.literal('task-note-v1'),
  task: z.string().trim().min(1).max(300).refine(safeText),
  note: z.string().trim().min(1).max(4000).refine(safeText),
});

/** Explicit delimiter: task title before the first pipe, literal note after it. */
export function parseCompoundPlan(input: string): z.infer<typeof planSchema> {
  const separator = input.indexOf('|');
  const parsed = planSchema.safeParse({
    kind: 'task-note-v1',
    task: separator < 0 ? '' : input.slice(0, separator),
    note: separator < 0 ? '' : input.slice(separator + 1),
  });
  if (!parsed.success)
    throw new UserError(
      'INVALID_PLAN',
      'Use /plan <task title> | <note text>.',
    );
  return parsed.data;
}

function noteTitle(content: string): string {
  let result = '';
  for (const character of content.split('\n')[0]!.trim()) {
    if (result.length + character.length > 200) break;
    result += character;
  }
  return result || 'Note';
}

@Injectable()
export class CompoundPlanService {
  constructor(
    private readonly auth: Authorization,
    private readonly tasks: TaskService,
    private readonly notes: NoteService,
  ) {}

  async propose(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    input: string,
    now = new Date(),
  ): Promise<string> {
    await this.auth.requireOwner(tx, ctx.ownerId);
    const plan = parseCompoundPlan(input);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ctx.ownerId}))`;
    const key = `${ctx.requestId}:compound`;
    const existing = await tx.pendingAction.findUnique({
      where: { ownerId: ctx.ownerId },
    });
    if (existing && existing.expiresAt > now) {
      const current = planSchema.safeParse(existing.proposal);
      if (
        existing.sourceKey === key &&
        current.success &&
        current.data.task === plan.task &&
        current.data.note === plan.note
      )
        return this.render(existing.id, plan);
      throw new UserError(
        'PLAN_PENDING',
        'You already have a pending clarification or plan. Finish it or use /cancel first.',
      );
    }
    if (existing) await tx.pendingAction.delete({ where: { id: existing.id } });
    const proposal = await tx.pendingAction.create({
      data: {
        id: randomUUID(),
        ownerId: ctx.ownerId,
        sourceKey: key,
        proposal: plan,
        expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      },
    });
    return this.render(proposal.id, plan);
  }

  private render(id: string, plan: z.infer<typeof planSchema>): string {
    return `Review this plan:\nTask: ${plan.task}\nNote: ${plan.note}\n\nThe task has no deadline. To create both, send /confirmplan ${id}\nUse /cancel to discard. This plan expires after 24 hours.`;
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
        'INVALID_PLAN_ID',
        'Use /confirmplan <plan ID> from the review message.',
      );
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ctx.ownerId}))`;
    const row = await tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "PendingAction" WHERE "ownerId" = ${ctx.ownerId}::uuid AND "id" = ${id}::uuid FOR UPDATE`;
    if (!row.length)
      throw new UserError(
        'PLAN_NOT_FOUND',
        'That plan is unavailable. Send /plan to create a new one.',
      );
    const pending = await tx.pendingAction.findUniqueOrThrow({ where: { id } });
    if (pending.expiresAt <= now)
      throw new UserError(
        'PLAN_EXPIRED',
        'That plan expired. Send /plan to create a new one.',
      );
    const parsed = planSchema.safeParse(pending.proposal);
    if (!parsed.success)
      throw new UserError(
        'INVALID_PLAN',
        'This is not a task and note plan. Finish the pending clarification or use /cancel.',
      );
    const plan = parsed.data;
    const taskInput = {
      title: plan.task,
      description: null,
      dueExpression: null,
    };
    const noteInput = { title: noteTitle(plan.note), content: plan.note };
    if (
      !toolSchemas.createTask.safeParse(taskInput).success ||
      !toolSchemas.createNote.safeParse(noteInput).success
    )
      throw new UserError(
        'INVALID_PLAN',
        'This plan can no longer be applied. Use /cancel and create a new plan.',
      );
    // The caller may catch UserError inside its transaction. The savepoint
    // ensures that any failure after the first write still rolls back both.
    await tx.$executeRaw`SAVEPOINT compound_plan`;
    try {
      const task = await this.tasks.create(
        tx,
        { ...ctx, sourceKey: `${pending.sourceKey}:task` },
        taskInput,
        NO_DEADLINE,
      );
      const note = await this.notes.create(
        tx,
        { ...ctx, sourceKey: `${pending.sourceKey}:note` },
        noteInput,
      );
      await tx.pendingAction.delete({ where: { id } });
      await tx.$executeRaw`RELEASE SAVEPOINT compound_plan`;
      return `Created task #${task.number}: ${task.title}\nSaved note #${note.number}: ${note.title}`;
    } catch (error) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT compound_plan`;
      await tx.$executeRaw`RELEASE SAVEPOINT compound_plan`;
      throw error;
    }
  }
}
