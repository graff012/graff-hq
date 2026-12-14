import { z } from 'zod';
import {
  CREATE_TASK_TOOL,
  createTaskSchema,
  safeText,
} from '../tasks/contracts.js';
import { workSourceSchema } from '../work/types.js';

const page = z.number().int().min(1).max(10000);
const number = z.number().int().min(1).max(2147483647);
const text = (max: number) =>
  z.string().trim().min(1).max(max).refine(safeText);

export const toolSchemas = {
  createTask: createTaskSchema,
  listTasks: z.strictObject({
    page,
    status: z.enum(['open', 'done', 'all']),
    due: z.enum(['any', 'today', 'tomorrow', 'overdue', 'week']),
    query: text(100).nullable(),
  }),
  completeTask: z
    .strictObject({ number: number.nullable(), title: text(300).nullable() })
    .refine(
      (value) => (value.number === null) !== (value.title === null),
      'Specify a task number or title',
    ),
  reopenTask: z.strictObject({ number }),
  editTask: z.strictObject({ number, title: text(300) }),
  editTaskDue: z.strictObject({ number, dueExpression: text(100).nullable() }),
  createNote: z.strictObject({ title: text(200), content: text(4000) }),
  appendNote: z.strictObject({ number, content: text(4000) }),
  searchNotes: z.strictObject({
    query: text(200).nullable(),
    number: number.nullable(),
    page,
  }),
  createReminder: z.strictObject({
    message: text(500),
    dueExpression: text(100).nullable(),
  }),
  listReminders: z.strictObject({ page, status: z.enum(['active', 'all']) }),
  cancelReminder: z.strictObject({ number }),
  getWorkOverview: z.strictObject({ source: workSourceSchema }),
  getWorkBriefing: z.strictObject({ source: workSourceSchema }),
  connectionStatus: z.strictObject({}),
  saveResearch: z.strictObject({
    url: text(2048),
    note: z.string().trim().max(2000).refine(safeText),
  }),
  searchResearch: z.strictObject({
    query: z.string().trim().max(200).refine(safeText),
    number: number.nullable(),
    page,
  }),
  getResearchDigest: z.strictObject({}),
  proposeTaskAndNote: z.strictObject({ task: text(300), note: text(4000) }),
  proposeDelete: z.strictObject({ entity: z.enum(['task', 'note']), number }),
  getBudgetStatus: z.strictObject({}),
  searchKnowledge: z.strictObject({ query: text(200) }),
  askKnowledge: z.strictObject({ question: text(200) }),
};

export type ToolName = keyof typeof toolSchemas;
export type ToolAction = {
  [K in ToolName]: { name: K; args: z.infer<(typeof toolSchemas)[K]> };
}[ToolName];

const descriptions: Record<ToolName, string> = {
  createTask: CREATE_TASK_TOOL.description,
  listTasks:
    'Read the owner’s saved tasks. Use page 1, open status, any due date and null query unless the owner requests filters. Never invent tasks or claim to list them without this tool.',
  completeTask:
    'Complete ONE task explicitly identified by the owner. Copy its number or a distinctive title phrase from their message; use null for the other field. Never guess task numbers.',
  reopenTask:
    'Reopen ONE completed task using its explicit owner-supplied number. Never guess task numbers.',
  editTask:
    'Rename ONE task using its explicit owner-supplied number and exact new title from the owner message. Never guess task numbers or invent titles.',
  editTaskDue:
    'Change or clear the deadline of ONE task using its explicit owner-supplied number. Copy the exact date/time expression verbatim from the message, or use null to clear the deadline. Never guess task numbers or invent dates.',
  createNote:
    'Save a note or idea explicitly requested by the owner. Produce a short title and copy the note content verbatim from the message, without the instruction prefix.',
  appendNote:
    'Append text to ONE existing note using its explicit owner-supplied number. Copy the appended text verbatim from the owner message. Never guess note numbers.',
  searchNotes:
    'Read or search saved notes. Use null query and null number to list recent notes. Copy an explicit note number when requested; otherwise search an owner-supplied phrase. Default page is 1.',
  createReminder:
    'Schedule ONE explicit reminder. Copy the date/time expression verbatim, such as tomorrow at 10:00, in 30 minutes, every day at 09:00, or every Monday at 9am. Do not remove recurrence words or invent a time. Use null when no date/time was supplied so the server can ask a follow-up. Preserve the requested message. A task due date is not automatically a reminder. Unsupported recurring patterns require clarification.',
  listReminders:
    'Read saved reminders. Default to active reminders and page 1. All status includes sent and cancelled reminders.',
  cancelReminder:
    'Cancel ONE reminder using its explicit owner-supplied number. Never guess which reminder to cancel.',
  getWorkOverview:
    'Read configured work sources: local repositories, GitHub issues/PRs, assigned Odoo tasks/activities, unread Gmail headers and Calendar events. Use all unless a source is explicitly selected. Never invent work records or claim an unconfigured account is connected.',
  getWorkBriefing:
    'Build a source-linked AI work briefing from configured work records and saved tasks/reminders. Use for priorities, planning the workday or a combined work summary. Reads are scoped; the briefing cannot send emails or change external accounts. Default source is all.',
  connectionStatus:
    'Show which work sources are configured and which need setup. This checks local configuration without requesting account data.',
  saveResearch:
    'Save ONE link explicitly provided by the owner to their private research list. Copy the full HTTPS URL exactly. Copy an optional owner-supplied note exactly or use an empty string. This stores a reference only; the linked page is not fetched or summarized.',
  searchResearch:
    'List or search the owner’s saved research links. Copy an explicitly supplied research number or query from the input; use null number, empty query and page 1 to list all.',
  getResearchDigest:
    'Summarize the owner’s previously saved research notes with links. Use only when the owner explicitly asks for a research digest or priorities for saved research. Source pages are not fetched.',
  proposeTaskAndNote:
    'When the owner explicitly requests both one task and one note, propose both for review. Copy each exact text span from the user request. The task will have no deadline. This tool only prepares a plan; the owner must confirm before anything is saved.',
  proposeDelete:
    'Prepare a confirmation to permanently delete ONE task or note using its explicit owner-supplied number. Never guess numbers; this only requests confirmation and never deletes immediately.',
  getBudgetStatus:
    'Show the current UTC billing month AI spend, remaining budget, and provider breakdown. Never invent spend figures.',
  searchKnowledge:
    'Search across the owner’s saved tasks, notes, research links, and tracked jobs. Copy the owner-supplied search terms verbatim.',
  askKnowledge:
    'Answer a question grounded strictly in the owner’s saved tasks, notes, research links, and tracked jobs using exact record citations. Copy the owner question verbatim.',
};

export const TOOL_DEFINITIONS = (Object.keys(toolSchemas) as ToolName[]).map(
  (name) => ({
    name,
    description: descriptions[name],
    parameters: z.toJSONSchema(toolSchemas[name]),
  }),
);

export function validateToolAction(
  name: string,
  args: unknown,
): ToolAction | null {
  if (!Object.prototype.hasOwnProperty.call(toolSchemas, name)) return null;
  const result = toolSchemas[name as ToolName].safeParse(args);
  return result.success ? ({ name, args: result.data } as ToolAction) : null;
}
