import 'reflect-metadata';
import { Authorization } from '../src/auth/auth.js';
import { JsonLogger } from '../src/common/logger.js';
import { AiBudget } from '../src/llm/budget.js';
import { DisabledProvider } from '../src/llm/provider.js';
import { ResearchDigestService } from '../src/research/digest.js';
import { embeddedDatabase } from './embedded-database.js';
import { makeConfig } from './helpers.js';

test('research digests query and return only the requesting owner’s saved links', async () => {
  const embedded = await embeddedDatabase();
  try {
    const config = makeConfig({ TELEGRAM_ALLOWED_USER_IDS: '123456789,999' });
    const owner = await embedded.db.user.create({
      data: { telegramId: '123456789' },
    });
    const other = await embedded.db.user.create({
      data: { telegramId: '999' },
    });
    await embedded.db.researchItem.createMany({
      data: [
        {
          ownerId: owner.id,
          number: 1,
          sourceUrl: 'https://example.com/owner',
          canonicalUrl: 'https://example.com/owner',
          sourceDomain: 'example.com',
          note: 'my idea',
          sourceKey: 'owner-source',
        },
        {
          ownerId: other.id,
          number: 1,
          sourceUrl: 'https://example.com/other',
          canonicalUrl: 'https://example.com/other',
          sourceDomain: 'example.com',
          note: 'other private idea',
          sourceKey: 'other-source',
        },
      ],
    });
    const auth = new Authorization(config);
    const service = new ResearchDigestService(
      config,
      embedded.db,
      auth,
      new AiBudget(embedded.db, config, new JsonLogger()),
      new DisabledProvider(),
      new JsonLogger(),
    );
    const reply = await service.prepare({
      ownerId: owner.id,
      sourceKey: 'req',
      requestId: 'req',
      receivedAt: new Date(),
      timezone: 'Asia/Tashkent',
    });
    expect(reply.text).toContain('https://example.com/owner');
    expect(reply.text).toContain('Your note: my idea');
    expect(reply.text).not.toContain('https://example.com/other');
    expect(reply.text).not.toContain('other private idea');
    expect(await embedded.db.aiUsage.count()).toBe(0);
  } finally {
    await embedded.close();
  }
});
