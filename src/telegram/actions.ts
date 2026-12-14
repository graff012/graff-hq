import { Injectable } from '@nestjs/common';
import type {
  Prisma,
  Task,
  Reminder,
  Note,
} from '../generated/prisma/client.js';
import type { RequestContext } from '../tasks/contracts.js';
import type { ToolAction } from '../tools/catalog.js';
import { TaskService } from '../tasks/tasks.js';
import { NoteService } from '../notes/notes.js';
import {
  ReminderService,
  type ReminderTarget,
} from '../reminders/reminders.js';
import {
  NO_DEADLINE,
  formatDeadline,
  resolveDeadline,
} from '../tasks/dates.js';
import { DateTime } from 'luxon';

const reminderStatuses: Record<Reminder['status'], string> = {
  SCHEDULED: 'scheduled',
  READY: 'waiting to send',
  SENT: 'sent',
  CANCELLED: 'cancelled',
  FAILED: 'delivery failed',
};
function preview(content: string): string {
  const characters = [...content];
  return characters.length > 220
    ? characters.slice(0, 220).join('') + '…'
    : content;
}

export function renderTasks(
  tasks: Task[],
  page: number,
  next = `/tasks ${page + 1}`,
): string {
  if (!tasks.length)
    return page === 1
      ? 'No matching tasks. Use /addtask <title> to save one.'
      : 'No tasks on this page.';
  return (
    tasks
      .slice(0, 10)
      .map(
        (task) =>
          `#${task.number}${task.status === 'DONE' ? ' ✓' : ''} ${task.title}${formatDeadline(task)}`,
      )
      .join('\n') + (tasks.length > 10 ? `\nMore tasks: ${next}` : '')
  );
}

function reminderLabel(reminder: Reminder): string {
  const repeat = reminder.recurrence
    ? ` — every ${reminder.recurrence === 'DAILY' ? 'day' : DateTime.fromJSDate(reminder.dueAt, { zone: reminder.timezone }).toFormat('cccc')} at ${String(reminder.recurrenceHour).padStart(2, '0')}:${String(reminder.recurrenceMinute).padStart(2, '0')} (${reminder.timezone}); next`
    : '';
  return `Reminder #${reminder.number}: ${reminder.message}${repeat}${formatDeadline({ dueKind: 'TIME', dueDate: null, dueAt: reminder.dueAt, dueTimezone: reminder.timezone })}`;
}

@Injectable()
export class ActionExecutor {
  constructor(
    private readonly tasks: TaskService,
    private readonly notes: NoteService,
    private readonly reminders: ReminderService,
  ) {}

  async editNote(
    tx: Prisma.TransactionClient,
    ownerId: string,
    number: number,
    content: string,
  ): Promise<Note> {
    return this.notes.edit(tx, ownerId, number, content);
  }

  async snoozeReminder(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    number: number,
    preset: '1h' | 'tmrw9',
    target: ReminderTarget,
  ): Promise<string> {
    const reminder = await this.reminders.snooze(
      tx,
      ctx,
      number,
      preset,
      target,
    );
    return `Snoozed: ${reminderLabel(reminder)}`;
  }

  async execute(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    action: ToolAction,
    target: ReminderTarget,
    preserveSource = false,
  ): Promise<string> {
    const operation = {
      ...ctx,
      sourceKey: preserveSource
        ? ctx.sourceKey
        : `${ctx.requestId}:${action.name}`,
    };
    switch (action.name) {
      case 'getWorkOverview':
      case 'getWorkBriefing':
      case 'connectionStatus':
      case 'saveResearch':
      case 'searchResearch':
      case 'getResearchDigest':
      case 'proposeTaskAndNote':
      case 'proposeDelete':
      case 'getBudgetStatus':
      case 'searchKnowledge':
      case 'askKnowledge':
        throw new Error('WORK_READ_MUST_BE_PREPARED_OUTSIDE_TRANSACTION');
      case 'createTask': {
        const task = await this.tasks.create(
          tx,
          operation,
          action.args,
          resolveDeadline(
            action.args.dueExpression,
            ctx.receivedAt,
            ctx.timezone,
          ),
        );
        return `Saved #${task.number}: ${task.title}${formatDeadline(task)}`;
      }
      case 'listTasks':
        return renderTasks(
          await this.tasks.list(tx, ctx.ownerId, action.args.page, {
            ...action.args,
            timezone: ctx.timezone,
          }),
          action.args.page,
          action.args.due === 'any' && !action.args.query
            ? `/tasks ${action.args.status} ${action.args.page + 1}`
            : `ask for page ${action.args.page + 1}, specifying the same status, date and title filters.`,
        );
      case 'completeTask': {
        const task =
          action.args.number === null
            ? await this.tasks.completeByTitle(
                tx,
                ctx.ownerId,
                action.args.title!,
              )
            : await this.tasks.complete(tx, ctx.ownerId, action.args.number);
        return `Completed #${task.number}: ${task.title}`;
      }
      case 'reopenTask': {
        const task = await this.tasks.reopen(
          tx,
          ctx.ownerId,
          action.args.number,
        );
        return `Reopened #${task.number}: ${task.title}${formatDeadline(task)}`;
      }
      case 'editTask': {
        const task = await this.tasks.editTitle(
          tx,
          ctx.ownerId,
          action.args.number,
          action.args.title,
        );
        return `Updated #${task.number}: ${task.title}${formatDeadline(task)}`;
      }
      case 'editTaskDue': {
        const deadline =
          action.args.dueExpression === null
            ? NO_DEADLINE
            : resolveDeadline(
                action.args.dueExpression,
                ctx.receivedAt,
                ctx.timezone,
              );
        const task = await this.tasks.editDue(
          tx,
          ctx.ownerId,
          action.args.number,
          deadline,
        );
        return `Updated #${task.number}: ${task.title}${formatDeadline(task) || ' (no deadline)'}`;
      }
      case 'createNote': {
        const note = await this.notes.create(tx, operation, action.args);
        return `Saved note #${note.number}: ${note.title}`;
      }
      case 'appendNote': {
        const note = await this.notes.append(
          tx,
          ctx.ownerId,
          action.args.number,
          action.args.content,
        );
        return `Appended to note #${note.number}: ${note.title}`;
      }
      case 'searchNotes': {
        const notes = await this.notes.search(tx, ctx.ownerId, action.args);
        if (!notes.length)
          return 'No matching notes. Use /note <text> to save one.';
        const full = action.args.number !== null;
        return (
          notes
            .slice(0, 10)
            .map(
              (note) =>
                `Note #${note.number}: ${note.title}\n${full ? note.content : preview(note.content)}`,
            )
            .join('\n\n') +
          (notes.length > 10
            ? `\nMore notes: /notes --page ${action.args.page + 1}${action.args.query ? ` ${action.args.query}` : ''}`
            : '') +
          (full ? '' : '\nRead a note: /viewnote <number>')
        );
      }
      case 'createReminder': {
        const reminder = await this.reminders.create(
          tx,
          operation,
          action.args,
          target,
        );
        return `Scheduled ${reminderLabel(reminder)}`;
      }
      case 'listReminders': {
        const list = await this.reminders.list(tx, ctx.ownerId, action.args);
        return list.length
          ? list
              .slice(0, 10)
              .map(
                (item) =>
                  `${reminderLabel(item)} [${reminderStatuses[item.status]}]`,
              )
              .join('\n') +
              (list.length > 10
                ? `\nMore: /reminders ${action.args.status === 'all' ? 'all ' : ''}${action.args.page + 1}`
                : '')
          : 'No matching reminders. Try /remind in 30 minutes <message>.';
      }
      case 'cancelReminder': {
        const reminder = await this.reminders.cancel(
          tx,
          ctx.ownerId,
          action.args.number,
        );
        return `Cancelled reminder #${reminder.number}: ${reminder.message}${reminder.recurrence ? '\nAny delivery already underway may still arrive.' : ''}`;
      }
    }
  }
}
