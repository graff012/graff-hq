import { z } from 'zod';

export const workSourceSchema = z.enum([
  'all',
  'local',
  'github',
  'odoo',
  'gmail',
  'calendar',
]);
export type WorkSource = Exclude<z.infer<typeof workSourceSchema>, 'all'>;
export interface WorkItem {
  id: string;
  source: WorkSource | 'tasks' | 'reminders';
  title: string;
  details: string;
  when: string | null;
  whenLabel: 'due' | 'updated' | 'received' | 'starts' | 'scheduled' | null;
  url: string | null;
}
export interface WorkSnapshot {
  source: WorkSource;
  status:
    | 'ready'
    | 'partial'
    | 'setup_needed'
    | 'unavailable'
    | 'unauthorized'
    | 'rate_limited';
  items: WorkItem[];
  message: string;
  truncated: boolean;
  fetchedAt: string;
}
export interface WorkRequest {
  mode: 'overview' | 'briefing' | 'connections';
  source: z.infer<typeof workSourceSchema>;
  question?: string;
}
export interface WorkReply {
  kind: 'work';
  operation: string;
  text: string;
}

export const workSummarySchema = z.strictObject({
  summary: z.string().max(600),
  priorities: z
    .array(
      z.strictObject({
        sourceId: z.string().min(1).max(100),
        reason: z.string().max(180),
      }),
    )
    .max(3),
  caveats: z.array(z.string().max(180)).max(3),
});
export type WorkSummary = z.infer<typeof workSummarySchema>;
export interface WorkSummaryResult {
  summary: unknown;
  inputTokens?: number;
  outputTokens?: number;
}
