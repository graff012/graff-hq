import 'reflect-metadata';
import { jest } from '@jest/globals';
import type { Update } from 'grammy/types';
import { Authorization } from '../src/auth/auth.js';
import { JsonLogger } from '../src/common/logger.js';
import type { Database } from '../src/database/database.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { NoteService } from '../src/notes/notes.js';
import type { Orchestrator } from '../src/orchestrator/orchestrator.js';
import { ReminderService } from '../src/reminders/reminders.js';
import {
  MtprotoFloodWaitError,
  type MtprotoChannelClient,
  type MtprotoFetchParams,
  type MtprotoFetchResult,
} from '../src/research/mtproto-client.js';
import { MtprotoChannelService } from '../src/research/mtproto-channels.js';
import { ResearchService } from '../src/research/research.js';
import { TaskService } from '../src/tasks/tasks.js';
import { ActionExecutor } from '../src/telegram/actions.js';
import { Dispatcher } from '../src/telegram/dispatcher.js';
import { Inbox } from '../src/telegram/inbox.js';
import { Outbox } from '../src/telegram/outbox.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

describe('MTProto allowlisted public channel ingestion (embedded PostgreSQL)', () => {
  let embedded: Awaited<ReturnType<typeof embeddedDatabase>>;
  const botId = '123456';
  const ownerTelegramId = '123456789';
  const secondTelegramId = '987654321';
  const sessionKey = 'ab'.repeat(32);

  beforeAll(async () => {
    embedded = await embeddedDatabase();
  });

  beforeEach(async () => {
    await embedded.db.$executeRawUnsafe(
      'TRUNCATE "OutboundMessage", "TelegramUpdate", "ExecutionRecord", "MtprotoChannelCursor", "ResearchItem", "User" CASCADE',
    );
  });

  afterAll(async () => {
    await embedded.close();
  });

  function baseConfig(overrides: NodeJS.ProcessEnv = {}) {
    return makeConfig({
      TELEGRAM_ALLOWED_USER_IDS: `${ownerTelegramId},${secondTelegramId}`,
      TELEGRAM_BOT_TOKEN: `${botId}:ABCDEFGHIJKLMNOPQRSTUVWXYZ`,
      WORK_OWNER_TELEGRAM_ID: ownerTelegramId,
      MTPROTO_ENABLED: 'true',
      MTPROTO_API_ID: '123456',
      MTPROTO_API_HASH: 'api-hash-secret-value',
      MTPROTO_SESSION_KEY: sessionKey,
      MTPROTO_CHANNELS: '["alpha_chan"]',
      MTPROTO_SYNC_INTERVAL_MS: '900000',
      MTPROTO_MAX_POSTS_PER_CHANNEL: '20',
      MTPROTO_REQUEST_TIMEOUT_MS: '15000',
      ...overrides,
    });
  }

  function trackedDb() {
    let depth = 0;
    const db = new Proxy(embedded.db, {
      get(target, property) {
        if (property === '$transaction') {
          return async (
            callback: (tx: Prisma.TransactionClient) => Promise<unknown>,
          ) => {
            depth++;
            try {
              return await target.$transaction(callback);
            } finally {
              depth--;
            }
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as Database;
    return { db, getDepth: () => depth };
  }

  test('Migration #13 enforces username and lastMessageId CHECK constraints', async () => {
    const owner = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId },
    });
    await expect(
      embedded.db.mtprotoChannelCursor.create({
        data: { ownerId: owner.id, username: 'BadName', lastMessageId: 0 },
      }),
    ).rejects.toThrow();
    await expect(
      embedded.db.mtprotoChannelCursor.create({
        data: { ownerId: owner.id, username: 'valid_chan', lastMessageId: -1 },
      }),
    ).rejects.toThrow();
    const valid = await embedded.db.mtprotoChannelCursor.create({
      data: { ownerId: owner.id, username: 'valid_chan', lastMessageId: 5 },
    });
    expect(valid.lastMessageId).toBe(5);
  });

  test('syncNow fetches outside transactions, saves posts ascending, advances cursor, and deduplicates replays', async () => {
    const { db, getDepth } = trackedDb();
    const owner = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId },
    });
    const config = baseConfig();
    const auth = new Authorization(config);
    const research = new ResearchService(auth);
    const logger = new JsonLogger();

    const fetchChannelPosts = jest.fn<
      MtprotoChannelClient['fetchChannelPosts']
    >(async (params: MtprotoFetchParams): Promise<MtprotoFetchResult> => {
      expect(getDepth()).toBe(0);
      if (params.minMessageId === 0) {
        return {
          channelId: '777001',
          username: 'alpha_chan',
          title: 'Alpha Channel',
          highestMessageId: 12,
          truncated: false,
          posts: [
            // Intentionally out of order to verify ascending commit order
            {
              messageId: 12,
              publishedAt: 1790000200,
              text: 'Second post /done 1',
              url: 'https://t.me/alpha_chan/12',
            },
            {
              messageId: 10,
              publishedAt: 1790000100,
              text: 'First post',
              url: 'https://t.me/alpha_chan/10',
            },
          ],
        };
      }
      return {
        channelId: '777001',
        username: 'alpha_chan',
        title: 'Alpha Channel',
        highestMessageId: 12,
        truncated: false,
        posts: [],
      };
    });

    const service = new MtprotoChannelService(
      config,
      db,
      auth,
      research,
      logger,
      { fetchChannelPosts },
    );

    const first = await service.syncNow(owner.id, {
      botId,
      chatId: ownerTelegramId,
      notify: true,
    });
    expect(first.saved).toBe(2);
    expect(first.failed).toBe(0);

    const items = await embedded.db.researchItem.findMany({
      where: { ownerId: owner.id },
      orderBy: { number: 'asc' },
    });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      number: 1,
      origin: 'TELEGRAM_CHANNEL',
      sourceUrl: 'https://t.me/alpha_chan/10',
      note: 'First post',
    });
    expect(items[1]).toMatchObject({
      number: 2,
      origin: 'TELEGRAM_CHANNEL',
      sourceUrl: 'https://t.me/alpha_chan/12',
      note: 'Second post /done 1',
    });

    const cursor = await embedded.db.mtprotoChannelCursor.findUniqueOrThrow({
      where: {
        ownerId_username: { ownerId: owner.id, username: 'alpha_chan' },
      },
    });
    expect(cursor.lastMessageId).toBe(12);
    expect(cursor.channelId).toBe('777001');
    expect(await embedded.db.outboundMessage.count()).toBe(1);

    // Replay with no new posts should not duplicate rows or notifications
    const second = await service.syncNow(owner.id, {
      botId,
      chatId: ownerTelegramId,
      notify: true,
    });
    expect(second.saved).toBe(0);
    expect(await embedded.db.researchItem.count()).toBe(2);
    expect(await embedded.db.outboundMessage.count()).toBe(1);
  });

  test('transaction rollback leaves lastMessageId unchanged and saves no partial posts', async () => {
    const owner = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId },
    });
    await embedded.db.mtprotoChannelCursor.create({
      data: {
        ownerId: owner.id,
        username: 'alpha_chan',
        channelId: '777001',
        lastMessageId: 5,
      },
    });
    const config = baseConfig();
    const auth = new Authorization(config);
    const research = new ResearchService(auth);
    let call = 0;
    jest
      .spyOn(research, 'addForwarded')
      .mockImplementation(async (tx, ctx, input) => {
        call += 1;
        if (call === 2) throw new Error('SIMULATED_TX_FAILURE');
        return ResearchService.prototype.addForwarded.call(
          research,
          tx,
          ctx,
          input,
        );
      });

    const client: MtprotoChannelClient = {
      fetchChannelPosts: async () => ({
        channelId: '777001',
        username: 'alpha_chan',
        title: 'Alpha',
        highestMessageId: 7,
        truncated: false,
        posts: [
          {
            messageId: 6,
            publishedAt: 1790000100,
            text: 'Post 6',
            url: 'https://t.me/alpha_chan/6',
          },
          {
            messageId: 7,
            publishedAt: 1790000200,
            text: 'Post 7',
            url: 'https://t.me/alpha_chan/7',
          },
        ],
      }),
    };
    const service = new MtprotoChannelService(
      config,
      embedded.db,
      auth,
      research,
      new JsonLogger(),
      client,
    );
    const result = await service.syncNow(owner.id);
    expect(result.failed).toBe(1);
    expect(result.saved).toBe(0);
    expect(await embedded.db.researchItem.count()).toBe(0);
    const cursor = await embedded.db.mtprotoChannelCursor.findUniqueOrThrow({
      where: {
        ownerId_username: { ownerId: owner.id, username: 'alpha_chan' },
      },
    });
    expect(cursor.lastMessageId).toBe(5);
  });

  test('flood-wait persists nextAllowedAt and skips channel until cooldown passes', async () => {
    const owner = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId },
    });
    const config = baseConfig();
    const auth = new Authorization(config);
    const fetchChannelPosts =
      jest.fn<MtprotoChannelClient['fetchChannelPosts']>();
    fetchChannelPosts
      .mockRejectedValueOnce(new MtprotoFloodWaitError(120))
      .mockResolvedValueOnce({
        channelId: '777001',
        username: 'alpha_chan',
        title: 'Alpha',
        highestMessageId: 20,
        truncated: false,
        posts: [
          {
            messageId: 20,
            publishedAt: 1790000500,
            text: 'After cooldown',
            url: 'https://t.me/alpha_chan/20',
          },
        ],
      });

    const service = new MtprotoChannelService(
      config,
      embedded.db,
      auth,
      new ResearchService(auth),
      new JsonLogger(),
      { fetchChannelPosts },
    );

    const t0 = new Date('2026-12-15T10:00:00.000Z');
    await service.syncNow(owner.id, { now: t0 });
    const cursorAfterFlood =
      await embedded.db.mtprotoChannelCursor.findUniqueOrThrow({
        where: {
          ownerId_username: { ownerId: owner.id, username: 'alpha_chan' },
        },
      });
    expect(cursorAfterFlood.lastMessageId).toBe(0);
    expect(cursorAfterFlood.lastError).toBe('FLOOD_WAIT');
    expect(cursorAfterFlood.nextAllowedAt?.toISOString()).toBe(
      '2026-12-15T10:02:00.000Z',
    );

    // During cooldown: skipped without contacting MTProto client
    const duringCooldown = await service.syncNow(owner.id, {
      now: new Date('2026-12-15T10:01:00.000Z'),
    });
    expect(duringCooldown.skippedCooldown).toBe(1);
    expect(fetchChannelPosts).toHaveBeenCalledTimes(1);

    // After cooldown: resumes and saves
    const afterCooldown = await service.syncNow(owner.id, {
      now: new Date('2026-12-15T10:02:01.000Z'),
    });
    expect(afterCooldown.saved).toBe(1);
    expect(fetchChannelPosts).toHaveBeenCalledTimes(2);
  });

  test('allowlist mismatch is rejected before commit without advancing cursor', async () => {
    const owner = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId },
    });
    await embedded.db.mtprotoChannelCursor.create({
      data: {
        ownerId: owner.id,
        username: 'alpha_chan',
        channelId: '777001',
        lastMessageId: 10,
      },
    });
    const config = baseConfig();
    const auth = new Authorization(config);
    const service = new MtprotoChannelService(
      config,
      embedded.db,
      auth,
      new ResearchService(auth),
      new JsonLogger(),
      {
        fetchChannelPosts: async () => ({
          channelId: '777001',
          username: 'hijacked_other_channel',
          title: 'Hijacked',
          highestMessageId: 99,
          truncated: false,
          posts: [
            {
              messageId: 99,
              publishedAt: 1790000100,
              text: 'Should not save',
              url: 'https://t.me/hijacked_other_channel/99',
            },
          ],
        }),
      },
    );
    const res = await service.syncNow(owner.id);
    expect(res.failed).toBe(1);
    expect(res.saved).toBe(0);
    expect(await embedded.db.researchItem.count()).toBe(0);
    const cursor = await embedded.db.mtprotoChannelCursor.findUniqueOrThrow({
      where: {
        ownerId_username: { ownerId: owner.id, username: 'alpha_chan' },
      },
    });
    expect(cursor.lastMessageId).toBe(10);
    expect(cursor.lastError).toBe('MTPROTO_CHANNEL_MISMATCH');
  });

  test('enforces work-owner isolation and outbox delivery rechecks', async () => {
    const owner = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId },
    });
    const otherUser = await embedded.db.user.create({
      data: { telegramId: secondTelegramId },
    });
    const inactiveOwner = await embedded.db.user.create({
      data: { telegramId: '555555555', active: false },
    });
    const config = baseConfig();
    const auth = new Authorization(config);
    const fetchChannelPosts = jest.fn<
      MtprotoChannelClient['fetchChannelPosts']
    >(async () => ({
      channelId: '777001',
      username: 'alpha_chan',
      title: 'Alpha',
      highestMessageId: 15,
      truncated: false,
      posts: [
        {
          messageId: 15,
          publishedAt: 1790000100,
          text: 'Owner post',
          url: 'https://t.me/alpha_chan/15',
        },
      ],
    }));
    const service = new MtprotoChannelService(
      config,
      embedded.db,
      auth,
      new ResearchService(auth),
      new JsonLogger(),
      { fetchChannelPosts },
    );

    await expect(service.syncNow(otherUser.id)).rejects.toThrow(
      'WORK_OWNER_REQUIRED',
    );
    await expect(service.syncNow(inactiveOwner.id)).rejects.toThrow(
      'FORBIDDEN',
    );
    expect(fetchChannelPosts).not.toHaveBeenCalled();

    // Queue notification for real owner, then verify Outbox blocks if MTPROTO_ENABLED flips false
    await service.syncNow(owner.id, {
      botId,
      chatId: ownerTelegramId,
      notify: true,
    });
    const disabledConfig = baseConfig({ MTPROTO_ENABLED: 'false' });
    const outbox = new Outbox(
      embedded.db,
      new Authorization(disabledConfig),
      new JsonLogger(),
      disabledConfig,
    );
    const send = jest.fn(async () => undefined);
    await outbox.deliverOne(botId, send);
    expect(send).not.toHaveBeenCalled();
    const msg = await embedded.db.outboundMessage.findFirstOrThrow();
    expect(msg.status).toBe('FAILED');
  });

  test('/channels and /channels sync work through Dispatcher', async () => {
    await embedded.db.user.create({ data: { telegramId: ownerTelegramId } });
    const config = baseConfig();
    const auth = new Authorization(config);
    const logger = new JsonLogger();
    const tasks = new TaskService(auth);
    const notes = new NoteService(auth);
    const reminders = new ReminderService(auth, config, embedded.db);
    const actions = new ActionExecutor(tasks, notes, reminders);
    const inbox = new Inbox(embedded.db, auth, config);
    const research = new ResearchService(auth);
    const mtproto = new MtprotoChannelService(
      config,
      embedded.db,
      auth,
      research,
      logger,
      {
        fetchChannelPosts: async () => ({
          channelId: '777001',
          username: 'alpha_chan',
          title: 'Alpha Channel',
          highestMessageId: 42,
          truncated: false,
          posts: [
            {
              messageId: 42,
              publishedAt: 1790000800,
              text: 'Channel update #42',
              url: 'https://t.me/alpha_chan/42',
            },
          ],
        }),
      },
    );
    const orchestrator = {
      prepare: jest.fn(async () => ({
        kind: 'reply' as const,
        text: 'unused',
      })),
    } as unknown as Orchestrator;
    const dispatcher = new Dispatcher(
      embedded.db,
      auth,
      tasks,
      orchestrator,
      inbox,
      logger,
      actions,
      undefined,
      undefined,
      research,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mtproto,
    );

    const makeUpdate = (id: number, text: string): Update => ({
      update_id: id,
      message: {
        message_id: id,
        date: Math.floor(Date.now() / 1000),
        chat: {
          id: Number(ownerTelegramId),
          type: 'private',
          first_name: 'Owner',
        },
        from: {
          id: Number(ownerTelegramId),
          is_bot: false,
          first_name: 'Owner',
        },
        text,
      },
    });

    await inbox.ingest(botId, [makeUpdate(1, '/channels')]);
    await dispatcher.process((await inbox.claim(botId))!);
    const statusMsg = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: `${botId}:1:reply:0` },
    });
    expect(statusMsg.text).toContain('MTProto channels: enabled');
    expect(statusMsg.text).toContain('@alpha_chan: not synced yet');

    await inbox.ingest(botId, [makeUpdate(2, '/channels sync')]);
    await dispatcher.process((await inbox.claim(botId))!);
    const syncMsg = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: `${botId}:2:reply:0` },
    });
    expect(syncMsg.text).toContain('1 new post(s) saved');
    expect(syncMsg.text).toContain('@alpha_chan: 1 new');

    await inbox.ingest(botId, [makeUpdate(3, '/channels')]);
    await dispatcher.process((await inbox.claim(botId))!);
    const statusAfter = await embedded.db.outboundMessage.findUniqueOrThrow({
      where: { operationKey: `${botId}:3:reply:0` },
    });
    expect(statusAfter.text).toContain('@alpha_chan: cursor #42');
    expect(orchestrator.prepare).not.toHaveBeenCalled();
  });

  test('runScheduled skips recently synced channels and syncs due channels with notifications', async () => {
    const owner = await embedded.db.user.create({
      data: { telegramId: ownerTelegramId },
    });
    const config = baseConfig({ MTPROTO_SYNC_INTERVAL_MS: '60000' });
    const auth = new Authorization(config);
    const fetchChannelPosts = jest.fn<
      MtprotoChannelClient['fetchChannelPosts']
    >(async () => ({
      channelId: '777001',
      username: 'alpha_chan',
      title: 'Alpha',
      highestMessageId: 50,
      truncated: false,
      posts: [
        {
          messageId: 50,
          publishedAt: 1790000900,
          text: 'Scheduled post #50',
          url: 'https://t.me/alpha_chan/50',
        },
      ],
    }));
    const service = new MtprotoChannelService(
      config,
      embedded.db,
      auth,
      new ResearchService(auth),
      new JsonLogger(),
      { fetchChannelPosts },
    );

    await service.runScheduled(botId, () => true);
    expect(fetchChannelPosts).toHaveBeenCalledTimes(1);
    expect(await embedded.db.outboundMessage.count()).toBe(1);

    // Immediately running again is skipped because lastSyncedAt < MTPROTO_SYNC_INTERVAL_MS ago
    await service.runScheduled(botId, () => true);
    expect(fetchChannelPosts).toHaveBeenCalledTimes(1);

    // Backdate lastSyncedAt to make channel due again
    await embedded.db.mtprotoChannelCursor.update({
      where: {
        ownerId_username: { ownerId: owner.id, username: 'alpha_chan' },
      },
      data: { lastSyncedAt: new Date(Date.now() - 120000) },
    });
    await service.runScheduled(botId, () => true);
    expect(fetchChannelPosts).toHaveBeenCalledTimes(2);
  });
});
