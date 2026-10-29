import { DateTime } from 'luxon';
import { UserError } from '../common/errors.js';
import type { Deadline } from './contracts.js';

export const NO_DEADLINE: Deadline = {
  dueKind: 'NONE',
  dueDate: null,
  dueAt: null,
  dueTimezone: null,
};

export function resolveDeadline(
  expression: string | null,
  receivedAt: Date,
  zone: string,
  now = new Date(),
): Deadline {
  if (expression === null) return NO_DEADLINE;
  const normalized = expression.toLowerCase().trim();
  const base = DateTime.fromJSDate(receivedAt, { zone });
  if (!base.isValid)
    throw new UserError(
      'INVALID_TIMEZONE',
      'The configured timezone is invalid.',
    );
  const relative = /^in (\d{1,4}) (minutes?|hours?|days?|weeks?)$/.exec(
    normalized,
  );
  if (relative) {
    const count = Number(relative[1]);
    const unit = relative[2]!.replace(/s$/, '') as
      'minute' | 'hour' | 'day' | 'week';
    const timed = base.plus({ [unit]: count });
    if (count < 1 || timed.toMillis() <= now.getTime())
      throw new UserError(
        'PAST_TIME',
        'That time has passed. Please choose a future date and time.',
      );
    return {
      dueKind: 'TIME',
      dueDate: null,
      dueAt: timed.toUTC().toJSDate(),
      dueTimezone: zone,
    };
  }
  const match =
    /^(today|tomorrow|(?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|\d{4}-\d{2}-\d{2})(?:\s+(?:at\s+)?(?:(\d{1,2})(?::([0-5]\d))?\s*(am|pm)|([01]?\d|2[0-3]):([0-5]\d)))?$/.exec(
      normalized,
    );
  if (!match)
    throw new UserError(
      'AMBIGUOUS_DATE',
      'Please use today, tomorrow, a weekday, or YYYY-MM-DD, optionally followed by HH:mm or an explicit am/pm time.',
    );
  const weekdayNames = [
    'monday',
    'tuesday',
    'wednesday',
    'thursday',
    'friday',
    'saturday',
    'sunday',
  ];
  const dayName = match[1]!.replace(/^next /, '');
  const weekday = weekdayNames.indexOf(dayName) + 1;
  const day =
    match[1] === 'today'
      ? base.startOf('day')
      : match[1] === 'tomorrow'
        ? base.plus({ days: 1 }).startOf('day')
        : weekday > 0
          ? match[1]!.startsWith('next ')
            ? base.startOf('week').plus({ weeks: 1, days: weekday - 1 })
            : base
                .startOf('day')
                .plus({ days: (weekday - base.weekday + 7) % 7 })
          : DateTime.fromISO(match[1]!, { zone }).startOf('day');
  if (!day.isValid)
    throw new UserError(
      'INVALID_DATE',
      'That calendar date is invalid. Please use YYYY-MM-DD.',
    );
  if (!match[2] && !match[5])
    return {
      dueKind: 'DATE',
      dueDate: new Date(`${day.toISODate()}T00:00:00Z`),
      dueAt: null,
      dueTimezone: zone,
    };
  if (match[2] && (Number(match[2]) < 1 || Number(match[2]) > 12))
    throw new UserError(
      'INVALID_TIME',
      'Use a valid time, such as 09:00 or 9am.',
    );
  const hour = match[2]
    ? (Number(match[2]) % 12) + (match[4] === 'pm' ? 12 : 0)
    : Number(match[5]);
  const minute = Number(match[3] ?? match[6] ?? 0);
  const timed = day.set({ hour, minute });
  if (
    timed.hour !== hour ||
    timed.minute !== minute ||
    timed.getPossibleOffsets().length !== 1
  ) {
    throw new UserError(
      'AMBIGUOUS_TIME',
      'That local time is ambiguous or does not exist. Please choose another time.',
    );
  }
  if (timed.toMillis() <= now.getTime())
    throw new UserError(
      'PAST_TIME',
      'That time has passed. Please choose a future date and time.',
    );
  return {
    dueKind: 'TIME',
    dueDate: null,
    dueAt: timed.toUTC().toJSDate(),
    dueTimezone: zone,
  };
}

export function formatDeadline(
  task: {
    dueKind: string;
    dueDate: Date | null;
    dueAt: Date | null;
    dueTimezone: string | null;
  },
  now = new Date(),
): string {
  const zone = task.dueTimezone ?? 'Asia/Tashkent';
  const today = DateTime.fromJSDate(now, { zone }).startOf('day');
  const due =
    task.dueKind === 'DATE' && task.dueDate
      ? DateTime.fromISO(task.dueDate.toISOString().slice(0, 10), { zone })
      : task.dueKind === 'TIME' && task.dueAt
        ? DateTime.fromJSDate(task.dueAt, { zone })
        : null;
  if (!due) return '';

  const daysAway = due.startOf('day').diff(today, 'days').days;
  const label =
    daysAway === 0
      ? 'today'
      : daysAway === 1
        ? 'tomorrow'
        : daysAway > 1 && daysAway <= 7 - today.weekday
          ? due.setLocale('en').toFormat('cccc')
          : due.toFormat('yyyy-MM-dd');
  return task.dueKind === 'TIME'
    ? ` — due ${label} at ${due.toFormat('HH:mm')} (${zone})`
    : ` — due ${label}`;
}
