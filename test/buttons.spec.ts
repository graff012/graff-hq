import {
  buildTelegramInlineKeyboard,
  callbackDataToCommand,
  deleteButtons,
  extractReplyButtons,
  hhDigestButtons,
  parseInlineButtons,
  planButtons,
  reminderButtons,
  sendConfirmButtons,
} from '../src/telegram/buttons.js';

describe('Telegram inline buttons', () => {
  const uuid = '11111111-2222-3333-4444-555555555555';

  describe('callbackDataToCommand', () => {
    test('maps allowlisted callback data to exact commands', () => {
      expect(callbackDataToCommand(`plan:ok:${uuid}`)).toBe(
        `/confirmplan ${uuid}`,
      );
      expect(callbackDataToCommand('plan:no')).toBe('/cancel');
      expect(callbackDataToCommand(`del:ok:${uuid}`)).toBe(
        `/confirmdelete ${uuid}`,
      );
      expect(callbackDataToCommand('del:no')).toBe('/cancel');
      expect(callbackDataToCommand(`tgsend:ok:${uuid}`)).toBe(
        `/confirmsend ${uuid}`,
      );
      expect(callbackDataToCommand('tgsend:no')).toBe('/cancel');
      expect(callbackDataToCommand('task:done:42')).toBe('/done 42');
      expect(callbackDataToCommand('tasks:open:2')).toBe('/tasks open 2');
      expect(callbackDataToCommand('tasks:done:10')).toBe('/tasks done 10');
      expect(callbackDataToCommand('tasks:all:10000')).toBe('/tasks all 10000');
      expect(callbackDataToCommand('rem:snooze:7:1h')).toBe(
        '/snoozereminder 7 1h',
      );
      expect(callbackDataToCommand('rem:snooze:7:tmrw9')).toBe(
        '/snoozereminder 7 tmrw9',
      );
      expect(callbackDataToCommand('rem:cancel:7')).toBe('/cancelreminder 7');
      expect(callbackDataToCommand('hh:save:123456:ru')).toBe(
        '/jobsave https://hh.ru/vacancy/123456',
      );
      expect(callbackDataToCommand('hh:save:987654:uz')).toBe(
        '/jobsave https://hh.uz/vacancy/987654',
      );
    });

    test('rejects arbitrary commands, SQL, oversized numbers, and invalid UUIDs', () => {
      expect(callbackDataToCommand('/done 1')).toBeNull();
      expect(callbackDataToCommand('task:done:0')).toBeNull();
      expect(callbackDataToCommand('task:done:2147483648')).toBeNull();
      expect(
        callbackDataToCommand('task:done:1; DROP TABLE "Task"'),
      ).toBeNull();
      expect(callbackDataToCommand('tasks:open:10001')).toBeNull();
      expect(callbackDataToCommand('tasks:other:1')).toBeNull();
      expect(callbackDataToCommand('plan:ok:not-a-uuid')).toBeNull();
      expect(callbackDataToCommand(`del:ok:${uuid}; rm -rf /`)).toBeNull();
      expect(callbackDataToCommand('tgsend:ok:not-a-uuid')).toBeNull();
      expect(callbackDataToCommand(`tgsend:ok:${uuid}; rm -rf /`)).toBeNull();
      expect(callbackDataToCommand('rem:snooze:1:2h')).toBeNull();
      expect(callbackDataToCommand('rem:snooze:2147483648:1h')).toBeNull();
      expect(callbackDataToCommand('rem:cancel:2147483648')).toBeNull();
      expect(callbackDataToCommand('hh:save:123:com')).toBeNull();
      expect(callbackDataToCommand('hh:save:abc:ru')).toBeNull();
      expect(callbackDataToCommand('')).toBeNull();
    });
  });

  describe('parseInlineButtons & buildTelegramInlineKeyboard', () => {
    test('validates rows, columns, text length, and 64-byte UTF-8 data limit', () => {
      const valid = [[{ text: '  Confirm  ', data: 'plan:no' }]];
      expect(parseInlineButtons(valid)).toEqual([
        [{ text: 'Confirm', data: 'plan:no' }],
      ]);

      // Exceeds 64 bytes UTF-8
      expect(
        parseInlineButtons([[{ text: 'Ok', data: 'x'.repeat(65) }]]),
      ).toBeUndefined();
      // Multi-byte UTF-8 exceeding 64 bytes
      expect(
        parseInlineButtons([[{ text: 'Ok', data: '✅'.repeat(22) }]]),
      ).toBeUndefined();
      // Empty / >6 rows / >4 cols
      expect(parseInlineButtons([])).toBeUndefined();
      expect(
        parseInlineButtons(
          Array.from({ length: 7 }, () => [{ text: 'A', data: 'a' }]),
        ),
      ).toBeUndefined();
      expect(
        parseInlineButtons([
          Array.from({ length: 5 }, (_, i) => ({ text: `${i}`, data: `${i}` })),
        ]),
      ).toBeUndefined();
      expect(
        parseInlineButtons([[{ text: 'x'.repeat(41), data: 'a' }]]),
      ).toBeUndefined();
      expect(parseInlineButtons(null)).toBeUndefined();
    });

    test('builds Telegram inline_keyboard markup', () => {
      expect(buildTelegramInlineKeyboard(undefined)).toBeUndefined();
      expect(buildTelegramInlineKeyboard([])).toBeUndefined();
      expect(buildTelegramInlineKeyboard(planButtons(uuid))).toEqual({
        inline_keyboard: [
          [
            { text: '✅ Confirm plan', callback_data: `plan:ok:${uuid}` },
            { text: '❌ Cancel', callback_data: 'plan:no' },
          ],
        ],
      });
    });

    test('builds reminder and hh digest buttons', () => {
      expect(reminderButtons(3, false)).toEqual([
        [
          { text: '⏰ Snooze 1h', data: 'rem:snooze:3:1h' },
          { text: '🌅 Tomorrow 09:00', data: 'rem:snooze:3:tmrw9' },
        ],
      ]);
      expect(reminderButtons(3, true)).toEqual([
        [
          { text: '⏰ Snooze 1h', data: 'rem:snooze:3:1h' },
          { text: '🌅 Tomorrow 09:00', data: 'rem:snooze:3:tmrw9' },
        ],
        [{ text: '🛑 Cancel series', data: 'rem:cancel:3' }],
      ]);
      expect(hhDigestButtons([])).toBeUndefined();
      expect(
        hhDigestButtons([
          { vacancyId: '101', url: 'https://hh.uz/vacancy/101' },
          { vacancyId: '202', url: 'https://hh.ru/vacancy/202' },
          { vacancyId: '303', url: 'https://hh.ru/vacancy/303' },
        ]),
      ).toEqual([
        [
          { text: '💾 Save #1', data: 'hh:save:101:uz' },
          { text: '💾 Save #2', data: 'hh:save:202:ru' },
        ],
        [{ text: '💾 Save #3', data: 'hh:save:303:ru' }],
      ]);
    });
  });

  describe('extractReplyButtons', () => {
    test('extracts plan, delete, and send confirmation buttons', () => {
      expect(
        extractReplyButtons(`Review:\nConfirm: /confirmplan ${uuid}`),
      ).toEqual(planButtons(uuid));
      expect(
        extractReplyButtons(`Delete task #1?\nConfirm: /confirmdelete ${uuid}`),
      ).toEqual(deleteButtons(uuid));
      expect(
        extractReplyButtons(
          `Review Telegram message before sending:\nTo: @alex\nMessage: Hi\n\nTo send it, send /confirmsend ${uuid}`,
        ),
      ).toEqual(sendConfirmButtons(uuid));
    });

    test('extracts open task completion buttons (max 6) and pagination', () => {
      const reply = [
        '#1 First task',
        '#2 ✓ Already done',
        '#3 Third task (due 2026-12-15)',
        '#4 Fourth',
        '#5 Fifth',
        '#6 Sixth',
        '#7 Seventh',
        '#8 Eighth',
        'More tasks: /tasks open 2',
      ].join('\n');
      expect(extractReplyButtons(reply)).toEqual([
        [
          { text: '✓ #1', data: 'task:done:1' },
          { text: '✓ #3', data: 'task:done:3' },
          { text: '✓ #4', data: 'task:done:4' },
        ],
        [
          { text: '✓ #5', data: 'task:done:5' },
          { text: '✓ #6', data: 'task:done:6' },
          { text: '✓ #7', data: 'task:done:7' },
        ],
        [{ text: 'Next page →', data: 'tasks:open:2' }],
      ]);
    });

    test('returns undefined when no buttons apply', () => {
      expect(extractReplyButtons('Saved #1: Buy milk')).toBeUndefined();
      expect(extractReplyButtons('#1 ✓ Completed task')).toBeUndefined();
    });
  });
});
