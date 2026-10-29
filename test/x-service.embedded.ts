import 'reflect-metadata';
import { jest } from '@jest/globals';
import { Authorization } from '../src/auth/auth.js';
import { JsonLogger } from '../src/common/logger.js';
import { AiBudget } from '../src/llm/budget.js';
import { XResearchService } from '../src/research/x-service.js';
import { Outbox } from '../src/telegram/outbox.js';
import { Inbox } from '../src/telegram/inbox.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { TaskService } from '../src/tasks/tasks.js';
import { NoteService } from '../src/notes/notes.js';
import { ReminderService } from '../src/reminders/reminders.js';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

test('X Search uses durable accounting, suppresses replay and checks privacy at delivery', async () => {
  const embedded = await embeddedDatabase();
  const url = 'https://x.com/source/status/123456';
  const citation = `[[1]](${url})`;
  const fake = jest.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          status: 'completed',
          usage: { cost_in_usd_ticks: 123456 },
          citations: [url],
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: citation,
                  annotations: [
                    {
                      type: 'url_citation',
                      url,
                      start_index: 0,
                      end_index: [...citation].length,
                    },
                  ],
                },
              ],
            },
          ],
        }),
        { status: 200 },
      ),
  );
  try {
    const config = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789,999',
      WORK_OWNER_TELEGRAM_ID: '123456789',
      XAI_SEARCH_ENABLED: 'true',
      XAI_API_KEY: 'local-test-key',
      XAI_SEARCH_RESERVE_USD: '1',
      LLM_MONTHLY_BUDGET_USD: '2',
    });
    const owner = await embedded.db.user.create({
      data: { telegramId: '123456789' },
    });
    const other = await embedded.db.user.create({
      data: { telegramId: '999' },
    });
    const auth = new Authorization(config);
    const service = new XResearchService(
      config,
      embedded.db,
      auth,
      new AiBudget(embedded.db, config, new JsonLogger()),
    );
    const ctx = {
      ownerId: owner.id,
      requestId: 'x-test',
      sourceKey: 'x-test',
      receivedAt: new Date(),
      timezone: 'Asia/Tashkent',
    };
    await expect(
      service.prepare({ ...ctx, ownerId: other.id }, 'AI agents'),
    ).rejects.toThrow('FORBIDDEN');
    expect(fake).not.toHaveBeenCalled();
    const result = await service.prepare(ctx, 'AI agents');
    expect(result.text).toContain(url);
    const usage = await embedded.db.aiUsage.findFirstOrThrow();
    expect(usage.status).toBe('COMPLETE');
    expect(usage.amount.toFixed(8)).toBe('0.00001235');
    await expect(service.prepare(ctx, 'AI agents')).rejects.toThrow(
      'AI_REQUEST_ALREADY_ATTEMPTED',
    );
    expect(fake).toHaveBeenCalledTimes(1);

    await embedded.db.executionRecord.create({
      data: { requestId: 'x-test', operation: 'searchX', outcome: 'success' },
    });
    await embedded.db.outboundMessage.create({
      data: {
        operationKey: 'x-test:reply:0',
        botId: 'bot',
        ownerId: owner.id,
        chatId: owner.telegramId,
        text: result.text,
      },
    });
    const off = makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: '123456789',
      XAI_SEARCH_ENABLED: 'false',
    });
    let sent = false;
    await new Outbox(
      embedded.db,
      new Authorization(off),
      new JsonLogger(),
      off,
    ).deliverOne('bot', async () => {
      sent = true;
    });
    expect(sent).toBe(false);
    expect((await embedded.db.outboundMessage.findFirstOrThrow()).status).toBe(
      'FAILED',
    );
    const inbox = new Inbox(embedded.db, auth, config);
    const tasks = new TaskService(auth);
    const dispatcher = new Dispatcher(
      embedded.db,
      auth,
      tasks,
      {} as Orchestrator,
      inbox,
      new JsonLogger(),
      new ActionExecutor(
        tasks,
        new NoteService(auth),
        new ReminderService(auth, config, embedded.db),
      ),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      service,
    );
    await inbox.ingest('bot', [
      {
        update_id: 2,
        message: {
          message_id: 2,
          date: Math.floor(Date.now() / 1000),
          from: { id: 123456789, is_bot: false, first_name: 'Owner' },
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          text: '/xsearch AI agents',
        },
      },
    ]);
    await dispatcher.process((await inbox.claim('bot'))!);
    expect(
      (
        await embedded.db.outboundMessage.findUniqueOrThrow({
          where: { operationKey: 'bot:2:reply:0' },
        })
      ).text,
    ).toContain(url);
    expect(
      (
        await embedded.db.executionRecord.findUniqueOrThrow({
          where: { requestId: 'bot:2' },
        })
      ).operation,
    ).toBe('searchX');
  } finally {
    fake.mockRestore();
    await embedded.close();
  }
});
