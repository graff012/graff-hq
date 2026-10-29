import { DateTime } from 'luxon';
import { UserError } from '../common/errors.js';

export interface Recurrence {
  recurrence: 'DAILY' | 'WEEKLY';
  recurrenceHour: number;
  recurrenceMinute: number;
}

const weekdays: Record<string, number> = {
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  sunday: 7,
};

/** Parse only explicit schedules; an unrecognized recurring phrase must not become one-off. */
export function parseRecurrence(
  expression: string | null,
  receivedAt: Date,
  timezone: string,
  now = new Date(),
): (Recurrence & { dueAt: Date }) | null {
  if (!expression || !/\b(?:every|daily|weekly)\b/i.test(expression))
    return null;
  const match =
    /^(?:every\s+(day|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(
      expression.trim(),
    );
  if (!match || (!match[3] && !match[4]))
    throw new UserError(
      'INVALID_RECURRENCE',
      'Use every day at 09:00 or every Monday at 9am. Include a time.',
    );
  let hour = Number(match[2]);
  const minute = Number(match[3] ?? '0');
  const meridiem = match[4]?.toLowerCase();
  if (minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23))
    throw new UserError(
      'INVALID_RECURRENCE',
      'Use a valid time, for example every day at 09:00.',
    );
  if (meridiem) hour = (hour % 12) + (meridiem === 'pm' ? 12 : 0);
  const anchor = DateTime.fromMillis(
    Math.max(receivedAt.getTime(), now.getTime()),
    { zone: timezone },
  );
  if (!anchor.isValid)
    throw new UserError('INVALID_TIMEZONE', 'Your saved timezone is invalid.');
  const day = match[1]?.toLowerCase() ?? 'day';
  const weekday = weekdays[day];
  let date = anchor
    .startOf('day')
    .plus({ days: weekday ? (weekday - anchor.weekday + 7) % 7 : 0 });
  let candidate = date.set({ hour, minute, second: 0, millisecond: 0 });
  if (candidate.toMillis() <= anchor.toMillis()) {
    date = date.plus({ days: weekday ? 7 : 1 });
    candidate = date.set({ hour, minute, second: 0, millisecond: 0 });
  }
  return {
    recurrence: weekday ? 'WEEKLY' : 'DAILY',
    recurrenceHour: hour,
    recurrenceMinute: minute,
    dueAt: candidate.toJSDate(),
  };
}

/** Advance in calendar days, preserving the requested local wall clock across DST. */
export function nextRecurrence(
  original: Date,
  timezone: string,
  recurrence: Recurrence,
  after = new Date(),
): Date {
  const base = DateTime.fromJSDate(original, { zone: timezone }).startOf('day');
  const current = DateTime.fromJSDate(after, { zone: timezone });
  if (!base.isValid || !current.isValid)
    throw new Error('INVALID_RECURRENCE_TIMEZONE');
  const step = recurrence.recurrence === 'WEEKLY' ? 7 : 1;
  const days = Math.max(
    0,
    Math.floor(current.startOf('day').diff(base, 'days').days),
  );
  let periods = Math.max(1, Math.floor(days / step));
  let candidate = base.plus({ days: periods * step }).set({
    hour: recurrence.recurrenceHour,
    minute: recurrence.recurrenceMinute,
    second: 0,
    millisecond: 0,
  });
  if (candidate.toMillis() <= Math.max(after.getTime(), original.getTime())) {
    periods++;
    candidate = base.plus({ days: periods * step }).set({
      hour: recurrence.recurrenceHour,
      minute: recurrence.recurrenceMinute,
      second: 0,
      millisecond: 0,
    });
  }
  return candidate.toJSDate();
}
