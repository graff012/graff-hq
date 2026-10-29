import { resolveDeadline, formatDeadline } from '../src/tasks/dates.js';

describe('deadline semantics', () => {
  const receipt = new Date('2026-10-14T20:00:00Z'); // October 15, 01:00 in Tashkent
  const now = new Date('2026-10-14T20:01:00Z');
  test('tomorrow uses original local receipt date, with no invented time', () => {
    const due = resolveDeadline('tomorrow', receipt, 'Asia/Tashkent', now);
    expect(due.dueDate?.toISOString()).toBe('2026-10-16T00:00:00.000Z');
    expect(due.dueAt).toBeNull();
    expect(formatDeadline(due, receipt)).toBe(' — due tomorrow');
  });
  test('explicit local time becomes UTC', () => {
    expect(
      resolveDeadline(
        'tomorrow at 10:30',
        receipt,
        'Asia/Tashkent',
        now,
      ).dueAt?.toISOString(),
    ).toBe('2026-10-16T05:30:00.000Z');
  });
  test('delayed processing does not change relative date', () => {
    expect(
      resolveDeadline(
        'tomorrow',
        receipt,
        'Asia/Tashkent',
        new Date('2026-11-01'),
      ).dueDate?.toISOString(),
    ).toContain('2026-10-16');
  });
  test.each([
    '10/11',
    'next week',
    'at 10:00',
    '2026-02-30',
    'tomorrow 25:00',
    'tomorrow 13pm',
  ])('clarifies %s', (value) => {
    expect(() =>
      resolveDeadline(value, receipt, 'Asia/Tashkent', now),
    ).toThrow();
  });
  test('past timed deadline is rejected', () => {
    expect(() =>
      resolveDeadline('today 00:10', receipt, 'Asia/Tashkent', now),
    ).toThrow('PAST_TIME');
  });
  test('DST overlap and nonexistent local time require clarification', () => {
    expect(() =>
      resolveDeadline('2027-11-07 01:30', receipt, 'America/New_York', now),
    ).toThrow('AMBIGUOUS_TIME');
    expect(() =>
      resolveDeadline('2027-03-14 02:30', receipt, 'America/New_York', now),
    ).toThrow('AMBIGUOUS_TIME');
  });
  test('no deadline remains absent', () =>
    expect(resolveDeadline(null, receipt, 'Asia/Tashkent')).toEqual({
      dueKind: 'NONE',
      dueDate: null,
      dueAt: null,
      dueTimezone: null,
    }));
});
