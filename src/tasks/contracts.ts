import { z } from 'zod';

export function safeText(value: string): boolean {
  return [...value].every((char) => {
    const point = char.codePointAt(0)!;
    return (
      (point >= 32 || char === '\n' || char === '\t' || char === '\r') &&
      !(point >= 0xd800 && point <= 0xdfff)
    );
  });
}

export const createTaskSchema = z.strictObject({
  title: z.string().trim().min(1).max(300).refine(safeText),
  description: z.string().trim().max(2000).refine(safeText).nullable(),
  dueExpression: z.string().trim().min(1).max(100).refine(safeText).nullable(),
});
export type CreateTaskArgs = z.infer<typeof createTaskSchema>;

export const CREATE_TASK_TOOL = {
  name: 'createTask',
  description:
    'Create ONE task explicitly requested by the owner. Preserve the exact date phrase from their text. Never invent a deadline. If intent or requested actions are uncertain, ask a question instead.',
  parameters: z.toJSONSchema(createTaskSchema),
};

export interface RequestContext {
  ownerId: string;
  requestId: string;
  sourceKey: string;
  receivedAt: Date;
  timezone: string;
}

export type Deadline =
  | { dueKind: 'NONE'; dueDate: null; dueAt: null; dueTimezone: null }
  | { dueKind: 'DATE'; dueDate: Date; dueAt: null; dueTimezone: string }
  | { dueKind: 'TIME'; dueDate: null; dueAt: Date; dueTimezone: string };
