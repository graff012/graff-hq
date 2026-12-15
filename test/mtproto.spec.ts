import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Api, errors, helpers } from 'teleproto';
import { parseConfig } from '../src/config/config.js';
import { ConfigurationError } from '../src/common/errors.js';
import {
  normalizeChannelUsername,
  openMtprotoSession,
  readEncryptedMtprotoSession,
  sealMtprotoSession,
} from '../src/research/mtproto-auth.js';
import {
  MtprotoFloodWaitError,
  extractFloodWaitSeconds,
  verifyResolvedPublicChannel,
} from '../src/research/mtproto-client.js';

describe('MTProto auth, config, and channel verification', () => {
  const validKey = 'ab'.repeat(32);

  test('sealMtprotoSession and openMtprotoSession round-trip and reject invalid keys or tampered payloads', () => {
    const payload = {
      sessionString: '1BVtsOHIBu...secret-session-string',
      apiId: 123456,
      connectedAt: '2026-12-15T10:00:00.000Z',
    };
    const sealed = sealMtprotoSession(payload, validKey);
    expect(sealed).not.toContain('secret-session-string');
    expect(openMtprotoSession(sealed, validKey)).toEqual(payload);

    expect(() => sealMtprotoSession(payload, 'short')).toThrow(
      'MTPROTO_SESSION_KEY_INVALID',
    );
    expect(() => openMtprotoSession(sealed, 'cd'.repeat(32))).toThrow(
      'MTPROTO_SESSION_DECRYPT_FAILED',
    );

    const parsed = JSON.parse(sealed) as Record<string, unknown>;
    parsed.ciphertext = Buffer.from('tampered').toString('base64');
    expect(() => openMtprotoSession(JSON.stringify(parsed), validKey)).toThrow(
      'MTPROTO_SESSION_DECRYPT_FAILED',
    );
    expect(() => openMtprotoSession('{not-json', validKey)).toThrow(
      'MTPROTO_SESSION_DECRYPT_FAILED',
    );
  });

  test('readEncryptedMtprotoSession rejects symlinks, directories, and path traversal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'graff-hq-mtproto-'));
    try {
      const realFile = join(dir, 'mtproto.json');
      const linkFile = join(dir, 'mtproto-link.json');
      const subDir = join(dir, 'subdir');
      mkdirSync(subDir);
      const sealed = sealMtprotoSession(
        {
          sessionString: 'session-token-value',
          apiId: 4242,
          connectedAt: '2026-12-15T10:00:00.000Z',
        },
        validKey,
      );
      writeFileSync(realFile, sealed, { mode: 0o600 });
      symlinkSync(realFile, linkFile);

      await expect(
        readEncryptedMtprotoSession(realFile, validKey),
      ).resolves.toMatchObject({ apiId: 4242 });

      await expect(
        readEncryptedMtprotoSession(linkFile, validKey),
      ).rejects.toThrow('MTPROTO_SESSION_SYMLINK_REJECTED');

      await expect(
        readEncryptedMtprotoSession(subDir, validKey),
      ).rejects.toThrow('MTPROTO_SESSION_NOT_REGULAR_FILE');

      await expect(
        readEncryptedMtprotoSession('../escape/mtproto.json', validKey),
      ).rejects.toThrow('MTPROTO_SESSION_PATH_INVALID');

      await expect(
        readEncryptedMtprotoSession('bad\u0000path.json', validKey),
      ).rejects.toThrow('MTPROTO_SESSION_PATH_INVALID');

      await expect(
        readEncryptedMtprotoSession('   ', validKey),
      ).rejects.toThrow('MTPROTO_SESSION_PATH_INVALID');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('normalizeChannelUsername accepts valid formats and rejects invalid references', () => {
    expect(normalizeChannelUsername('Durov')).toBe('durov');
    expect(normalizeChannelUsername('@News_Room1')).toBe('news_room1');
    expect(normalizeChannelUsername('https://t.me/Tech_Updates')).toBe(
      'tech_updates',
    );
    expect(normalizeChannelUsername('abcd')).toBe('abcd');

    expect(normalizeChannelUsername('')).toBeNull();
    expect(normalizeChannelUsername('@@durov')).toBeNull();
    expect(normalizeChannelUsername('1channel')).toBeNull();
    expect(normalizeChannelUsername('abc')).toBeNull();
    expect(normalizeChannelUsername('http://t.me/durov')).toBeNull();
    expect(normalizeChannelUsername('https://t.me/durov/123')).toBeNull();
    expect(normalizeChannelUsername('https://t.me/durov?start=1')).toBeNull();
    expect(normalizeChannelUsername('https://t.me/durov#frag')).toBeNull();
    expect(normalizeChannelUsername('https://evil.example/durov')).toBeNull();
    expect(normalizeChannelUsername('bad\nname')).toBeNull();
  });

  test('verifyResolvedPublicChannel accepts public broadcast channels and rejects all mismatches', () => {
    const channel = new Api.Channel({
      id: helpers.returnBigInt(100123456),
      accessHash: helpers.returnBigInt(999),
      title: 'Public Tech\u0000 Feed',
      username: 'TechFeed',
      broadcast: true,
      megagroup: false,
      photo: new Api.ChatPhotoEmpty(),
      date: 1790000000,
    });
    expect(verifyResolvedPublicChannel(channel, 'techfeed')).toEqual({
      channelId: '100123456',
      username: 'techfeed',
      title: 'Public Tech Feed',
    });
    expect(
      verifyResolvedPublicChannel(channel, 'techfeed', '100123456'),
    ).toMatchObject({ channelId: '100123456' });

    expect(() =>
      verifyResolvedPublicChannel(channel, 'techfeed', '999999'),
    ).toThrow('MTPROTO_CHANNEL_MISMATCH');
    expect(() => verifyResolvedPublicChannel(channel, 'otherfeed')).toThrow(
      'MTPROTO_CHANNEL_MISMATCH',
    );

    const megagroup = new Api.Channel({
      id: helpers.returnBigInt(100123457),
      accessHash: helpers.returnBigInt(999),
      title: 'Group Chat',
      username: 'techfeed',
      broadcast: false,
      megagroup: true,
      photo: new Api.ChatPhotoEmpty(),
      date: 1790000000,
    });
    expect(() => verifyResolvedPublicChannel(megagroup, 'techfeed')).toThrow(
      'MTPROTO_CHANNEL_MISMATCH',
    );

    const user = new Api.User({
      id: helpers.returnBigInt(12345),
      username: 'techfeed',
      firstName: 'Person',
    });
    expect(() => verifyResolvedPublicChannel(user, 'techfeed')).toThrow(
      'MTPROTO_CHANNEL_MISMATCH',
    );

    const basicChat = new Api.Chat({
      id: helpers.returnBigInt(555),
      title: 'Private Basic Chat',
      photo: new Api.ChatPhotoEmpty(),
      participantsCount: 2,
      date: 1790000000,
      version: 1,
    });
    expect(() => verifyResolvedPublicChannel(basicChat, 'techfeed')).toThrow(
      'MTPROTO_CHANNEL_MISMATCH',
    );

    const forbidden = new Api.ChannelForbidden({
      id: helpers.returnBigInt(556),
      accessHash: helpers.returnBigInt(1),
      title: 'Forbidden',
      broadcast: true,
    });
    expect(() => verifyResolvedPublicChannel(forbidden, 'techfeed')).toThrow(
      'MTPROTO_CHANNEL_MISMATCH',
    );

    expect(() => verifyResolvedPublicChannel(null, 'techfeed')).toThrow(
      'MTPROTO_CHANNEL_MISMATCH',
    );
  });

  test('extractFloodWaitSeconds handles MtprotoFloodWaitError, teleproto FloodWaitError, and FLOOD_WAIT strings', () => {
    expect(extractFloodWaitSeconds(new MtprotoFloodWaitError(75))).toBe(75);
    expect(
      extractFloodWaitSeconds(
        new errors.FloodWaitError({
          request: {} as never,
          capture: 42,
        }),
      ),
    ).toBe(42);
    expect(extractFloodWaitSeconds(new Error('RPC FLOOD_WAIT_180'))).toBe(180);
    expect(extractFloodWaitSeconds('FLOOD_WAIT_15')).toBe(15);
    expect(extractFloodWaitSeconds(new Error('OTHER_ERROR'))).toBeNull();
  });

  test('MTPROTO_* config validation normalizes channels and requires credentials when enabled without echoing secrets', () => {
    const parsed = parseConfig({
      DATABASE_URL: 'postgresql://test:test@localhost:55439/graffhq_test',
      LLM_PROVIDER: 'none',
      MTPROTO_ENABLED: 'true',
      MTPROTO_API_ID: '123456',
      MTPROTO_API_HASH: 'secret-api-hash-value',
      MTPROTO_SESSION_KEY: validKey,
      MTPROTO_CHANNELS: '["@ChannelOne", "channelone", "Second_Chan"]',
    });
    expect(parsed.MTPROTO_CHANNELS).toEqual(['channelone', 'second_chan']);

    let error: unknown;
    try {
      parseConfig({
        DATABASE_URL: 'postgresql://test:test@localhost:55439/graffhq_test',
        LLM_PROVIDER: 'none',
        MTPROTO_ENABLED: 'true',
        MTPROTO_API_ID: '0',
        MTPROTO_API_HASH: '',
        MTPROTO_SESSION_KEY: '',
        MTPROTO_CHANNELS: '[]',
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConfigurationError);
    const problems = (error as ConfigurationError).problems.map(
      (p) => p.variable,
    );
    expect(problems).toEqual(
      expect.arrayContaining([
        'MTPROTO_API_ID',
        'MTPROTO_API_HASH',
        'MTPROTO_SESSION_KEY',
        'MTPROTO_CHANNELS',
      ]),
    );
  });
});
