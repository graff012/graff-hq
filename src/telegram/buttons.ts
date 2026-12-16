import { z } from 'zod';

export interface InlineButton {
  text: string;
  data: string;
}

export type InlineButtonRows = InlineButton[][];

const inlineButtonSchema = z.object({
  text: z.string().trim().min(1).max(40),
  data: z
    .string()
    .min(1)
    .refine((v) => Buffer.byteLength(v, 'utf8') <= 64),
});

export const inlineButtonRowsSchema = z
  .array(z.array(inlineButtonSchema).min(1).max(4))
  .min(1)
  .max(6);

export function parseInlineButtons(
  value: unknown,
): InlineButtonRows | undefined {
  const parsed = inlineButtonRowsSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function buildTelegramInlineKeyboard(
  rows?: InlineButtonRows,
):
  { inline_keyboard: { text: string; callback_data: string }[][] } | undefined {
  if (!rows?.length) return undefined;
  return {
    inline_keyboard: rows.map((row) =>
      row.map((btn) => ({ text: btn.text, callback_data: btn.data })),
    ),
  };
}

const UUID_RE =
  '([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})';
const PLAN_OK_RE = new RegExp(`^plan:ok:${UUID_RE}$`, 'i');
const DEL_OK_RE = new RegExp(`^del:ok:${UUID_RE}$`, 'i');
const TGSEND_OK_RE = new RegExp(`^tgsend:ok:${UUID_RE}$`, 'i');
const TASK_DONE_RE = /^task:done:([1-9]\d{0,9})$/;
const TASKS_PAGE_RE = /^tasks:(open|done|all):([1-9]\d{0,4})$/;
const REM_SNOOZE_RE = /^rem:snooze:([1-9]\d{0,9}):(1h|tmrw9)$/;
const REM_CANCEL_RE = /^rem:cancel:([1-9]\d{0,9})$/;
const HH_SAVE_RE = /^hh:save:([1-9]\d{0,19}):(ru|uz)$/;

const MAX_INT32 = 2147483647;

export function callbackDataToCommand(data: string): string | null {
  if (data === 'plan:no' || data === 'del:no' || data === 'tgsend:no')
    return '/cancel';
  let m = PLAN_OK_RE.exec(data);
  if (m) return `/confirmplan ${m[1]}`;
  m = DEL_OK_RE.exec(data);
  if (m) return `/confirmdelete ${m[1]}`;
  m = TGSEND_OK_RE.exec(data);
  if (m) return `/confirmsend ${m[1]}`;
  m = TASK_DONE_RE.exec(data);
  if (m && Number(m[1]) <= MAX_INT32) return `/done ${m[1]}`;
  m = TASKS_PAGE_RE.exec(data);
  if (m && Number(m[2]) <= 10000) return `/tasks ${m[1]} ${m[2]}`;
  m = REM_SNOOZE_RE.exec(data);
  if (m && Number(m[1]) <= MAX_INT32) return `/snoozereminder ${m[1]} ${m[2]}`;
  m = REM_CANCEL_RE.exec(data);
  if (m && Number(m[1]) <= MAX_INT32) return `/cancelreminder ${m[1]}`;
  m = HH_SAVE_RE.exec(data);
  if (m) return `/jobsave https://hh.${m[2]}/vacancy/${m[1]}`;
  return null;
}

export function planButtons(proposalId: string): InlineButtonRows {
  return [
    [
      { text: '✅ Confirm plan', data: `plan:ok:${proposalId}` },
      { text: '❌ Cancel', data: 'plan:no' },
    ],
  ];
}

export function deleteButtons(proposalId: string): InlineButtonRows {
  return [
    [
      { text: '🗑 Confirm delete', data: `del:ok:${proposalId}` },
      { text: '❌ Cancel', data: 'del:no' },
    ],
  ];
}

export function sendConfirmButtons(proposalId: string): InlineButtonRows {
  return [
    [
      { text: '✉️ Confirm send', data: `tgsend:ok:${proposalId}` },
      { text: '❌ Cancel', data: 'tgsend:no' },
    ],
  ];
}

export function reminderButtons(
  number: number,
  recurring: boolean,
): InlineButtonRows {
  const rows: InlineButtonRows = [
    [
      { text: '⏰ Snooze 1h', data: `rem:snooze:${number}:1h` },
      { text: '🌅 Tomorrow 09:00', data: `rem:snooze:${number}:tmrw9` },
    ],
  ];
  if (recurring) {
    rows.push([{ text: '🛑 Cancel series', data: `rem:cancel:${number}` }]);
  }
  return rows;
}

export function hhDigestButtons(
  vacancies: { vacancyId: string; url: string }[],
): InlineButtonRows | undefined {
  const items = vacancies.slice(0, 8);
  if (!items.length) return undefined;
  const buttons: InlineButton[] = items.map((v, i) => ({
    text: `💾 Save #${i + 1}`,
    data: `hh:save:${v.vacancyId}:${v.url.startsWith('https://hh.uz/') ? 'uz' : 'ru'}`,
  }));
  const rows: InlineButtonRows = [];
  for (let i = 0; i < buttons.length; i += 2) {
    rows.push(buttons.slice(i, i + 2));
  }
  return rows;
}

const CONFIRM_PLAN_RE = new RegExp(`\\/confirmplan ${UUID_RE}`, 'i');
const CONFIRM_DELETE_RE = new RegExp(`\\/confirmdelete ${UUID_RE}`, 'i');
const CONFIRM_SEND_RE = new RegExp(`\\/confirmsend ${UUID_RE}`, 'i');
const OPEN_TASK_LINE_RE = /^#([1-9]\d{0,9})\s+(?!✓)/;
const MORE_TASKS_RE = /More tasks: \/tasks (open|done|all) ([1-9]\d{0,4})/;

export function extractReplyButtons(
  replyText: string,
): InlineButtonRows | undefined {
  const planMatch = CONFIRM_PLAN_RE.exec(replyText);
  if (planMatch) return planButtons(planMatch[1]!);

  const deleteMatch = CONFIRM_DELETE_RE.exec(replyText);
  if (deleteMatch) return deleteButtons(deleteMatch[1]!);

  const sendMatch = CONFIRM_SEND_RE.exec(replyText);
  if (sendMatch) return sendConfirmButtons(sendMatch[1]!);

  const taskButtons: InlineButton[] = [];
  for (const line of replyText.split('\n')) {
    if (taskButtons.length >= 6) break;
    const m = OPEN_TASK_LINE_RE.exec(line);
    if (m && Number(m[1]) <= MAX_INT32) {
      taskButtons.push({ text: `✓ #${m[1]}`, data: `task:done:${m[1]}` });
    }
  }

  const rows: InlineButtonRows = [];
  for (let i = 0; i < taskButtons.length; i += 3) {
    rows.push(taskButtons.slice(i, i + 3));
  }

  const pageMatch = MORE_TASKS_RE.exec(replyText);
  if (pageMatch && Number(pageMatch[2]) <= 10000) {
    rows.push([
      {
        text: 'Next page →',
        data: `tasks:${pageMatch[1]}:${pageMatch[2]}`,
      },
    ]);
  }

  return rows.length ? rows : undefined;
}
