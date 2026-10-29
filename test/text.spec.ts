import { splitTelegramText } from '../src/telegram/text.js';
import { createTaskSchema } from '../src/tasks/contracts.js';

test('reply splitting preserves an emoji on the chunk boundary', () => {
  const text = 'x'.repeat(3499) + '😀' + 'y'.repeat(100);
  const chunks = splitTelegramText(text);
  expect(chunks.join('')).toBe(text);
  expect(chunks.every((chunk) => chunk.length <= 3500)).toBe(true);
  expect(chunks[1]?.startsWith('😀')).toBe(true);
});

test.each([
  { title: 'Read', description: '\u0000', dueExpression: null },
  { title: 'Read', description: null, dueExpression: '\u0000' },
  { title: '\ud800', description: null, dueExpression: null },
])('rejects PostgreSQL-incompatible text %#', (args) => {
  expect(createTaskSchema.safeParse(args).success).toBe(false);
});
