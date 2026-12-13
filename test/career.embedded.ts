import 'reflect-metadata';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { CareerPreferenceService } from '../src/career/preferences.js';
import { Authorization } from '../src/auth/auth.js';
import { JsonLogger } from '../src/common/logger.js';
import { TaskService } from '../src/tasks/tasks.js';
import { NoteService } from '../src/notes/notes.js';
import { ReminderService } from '../src/reminders/reminders.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { Inbox } from '../src/telegram/inbox.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

test('/jobs redirects to /hhalerts without external calls while /career preferences still persist', async () => {
  const embedded = await embeddedDatabase();
  try {
    const db = embedded.db;
    const config = makeConfig();
    const auth = new Authorization(config);
    const tasks = new TaskService(auth);
    const inbox = new Inbox(db, auth, config);
    const orchestrator = {
      prepare: async () => ({
        kind: 'reply' as const,
        text: 'Use /hhalerts to review stored HH email alerts.',
      }),
    } as unknown as Orchestrator;
    const dispatcher = new Dispatcher(
      db,
      auth,
      tasks,
      orchestrator,
      inbox,
      new JsonLogger(),
      new ActionExecutor(
        tasks,
        new NoteService(auth),
        new ReminderService(auth, config, db),
      ),
      undefined,
      undefined,
      undefined,
      new CareerPreferenceService(auth),
    );
    await inbox.ingest('career-bot', [
      {
        update_id: 1,
        message: {
          message_id: 1,
          date: Math.floor(Date.now() / 1000),
          from: { id: 123456789, is_bot: false, first_name: 'Owner' },
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          text: '/jobs TypeScript',
        },
      },
    ]);
    await dispatcher.process((await inbox.claim('career-bot'))!);
    const jobsReply = (await db.outboundMessage.findFirstOrThrow()).text ?? '';
    expect(jobsReply).toContain('/hhalerts');
    expect(jobsReply).toContain('@hh_rabota_bot');

    await inbox.ingest('career-bot', [
      {
        update_id: 2,
        message: {
          message_id: 2,
          date: Math.floor(Date.now() / 1000),
          from: { id: 123456789, is_bot: false, first_name: 'Owner' },
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          text: '/career skills TypeScript, SQL',
        },
      },
    ]);
    await dispatcher.process((await inbox.claim('career-bot'))!);
    expect(
      (
        await db.outboundMessage.findUniqueOrThrow({
          where: { operationKey: 'career-bot:2:reply:0' },
        })
      ).text,
    ).toContain('TypeScript, SQL');
  } finally {
    await embedded.close();
  }
});
