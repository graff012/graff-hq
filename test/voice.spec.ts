import 'reflect-metadata';
import {
  voiceMetadata,
  parseVoiceMetadata,
  opusDurationSeconds,
  VOICE_REJECTED,
} from '../src/telegram/voice-format.js';
import { VoiceService, type VoiceGateway } from '../src/telegram/voice.js';
import type { Authorization } from '../src/auth/auth.js';
import type { Database } from '../src/database/database.js';
import type { AiBudget } from '../src/llm/budget.js';
import { makeConfig } from './helpers.js';

function ogg(packet: Buffer, count: number): Buffer {
  const head = Buffer.alloc(19);
  head.write('OpusHead');
  const packets = [
    head,
    Buffer.from('OpusTags'),
    ...Array.from({ length: count }, () => packet),
  ];
  const page = Buffer.alloc(27 + packets.length);
  page.write('OggS');
  page[5] = 6;
  page.writeUInt32LE(77, 14);
  page[26] = packets.length;
  packets.forEach((p, i) => {
    page[27 + i] = p.length;
  });
  return Buffer.concat([page, ...packets]);
}

describe('voice validation and spending', () => {
  test('persists minimal bounded metadata', () => {
    const value = voiceMetadata('valid_file-id_1', 4, 4321);
    expect(parseVoiceMetadata(value)).toEqual({
      fileId: 'valid_file-id_1',
      duration: 4,
      size: 4321,
    });
    expect(voiceMetadata('../bad', 4, 5)).toBe(VOICE_REJECTED);
    expect(voiceMetadata('file', 301, 5)).toBe(VOICE_REJECTED);
    expect(parseVoiceMetadata('\u0001voice:id:999:0')).toBeNull();
  });
  test('measures Opus frame duration independently of Ogg granules and rejects malformed or oversized streams', () => {
    // Config 16, one 2.5ms frame per packet.
    const audio = ogg(Buffer.from([16 << 3]), 80);
    expect(opusDurationSeconds(audio, 1)).toBe(0.2);
    expect(() =>
      opusDurationSeconds(ogg(Buffer.from([3 << 3]), 20), 1),
    ).toThrow();
    expect(() => opusDurationSeconds(Buffer.from('not audio'), 120)).toThrow();
    expect(() =>
      opusDurationSeconds(ogg(Buffer.from([(16 << 3) | 3, 0]), 1), 120),
    ).toThrow();
  });
  test('checks auth twice, reserves measured audio against shared budget, and transcribes', async () => {
    const cfg = makeConfig({
      TELEGRAM_BOT_TOKEN: '12345:abcdefghijklmnopqrstuvwx',
      OPENAI_API_KEY: 'test-placeholder',
    });
    const events: string[] = [];
    const auth = {
      requireOwner: async () => {
        events.push('auth');
      },
    } as unknown as Authorization;
    const budget = {
      reserveAmount: async (_id: string, amount: number, provider: string) => {
        expect(amount).toBeGreaterThan(0);
        expect(provider).toBe('openai');
        events.push('reserve');
        return 'reservation';
      },
      finishAmount: async (_id: string, success: boolean) => {
        expect(success).toBe(true);
        events.push('complete');
      },
    } as unknown as AiBudget;
    const gateway = {
      download: async () => {
        events.push('download');
        return ogg(Buffer.from([16 << 3]), 80);
      },
      remux: async () => {
        events.push('remux');
        return Buffer.from('WebM');
      },
      transcribe: async (audio: Buffer) => {
        expect(audio.toString()).toBe('WebM');
        events.push('transcribe');
        return '  add a task  ';
      },
    } as unknown as VoiceGateway;
    const voice = new VoiceService(cfg, {} as Database, auth, budget, gateway);
    const result = await voice.transcribe(
      {
        ownerId: 'owner',
        requestId: 'request',
        sourceKey: 'request',
        receivedAt: new Date(),
        timezone: 'Asia/Tashkent',
      },
      voiceMetadata('file', 1, 100),
    );
    expect(result).toBe('add a task');
    expect(events).toEqual([
      'auth',
      'download',
      'remux',
      'auth',
      'reserve',
      'transcribe',
      'complete',
    ]);
  });
  test('never downloads or transcribes when authorization fails', async () => {
    const cfg = makeConfig({
      TELEGRAM_BOT_TOKEN: '12345:abcdefghijklmnopqrstuvwx',
      OPENAI_API_KEY: 'test-placeholder',
    });
    const auth = {
      requireOwner: async () => {
        throw new Error('FORBIDDEN');
      },
    } as unknown as Authorization;
    let called = false;
    const gateway = {
      download: async () => {
        called = true;
        return Buffer.alloc(0);
      },
    } as unknown as VoiceGateway;
    const voice = new VoiceService(
      cfg,
      {} as Database,
      auth,
      {} as AiBudget,
      gateway,
    );
    await expect(
      voice.transcribe(
        {
          ownerId: 'owner',
          requestId: 'request',
          sourceKey: 'request',
          receivedAt: new Date(),
          timezone: 'Asia/Tashkent',
        },
        voiceMetadata('file', 1, 100),
      ),
    ).rejects.toThrow('FORBIDDEN');
    expect(called).toBe(false);
  });
  test('does not reserve budget or call OpenAI if remux fails', async () => {
    const cfg = makeConfig({
      TELEGRAM_BOT_TOKEN: '12345:abcdefghijklmnopqrstuvwx',
      OPENAI_API_KEY: 'test-placeholder',
    });
    const auth = {
      requireOwner: async () => undefined,
    } as unknown as Authorization;
    let reserved = false;
    let transmitted = false;
    const budget = {
      reserveAmount: async () => {
        reserved = true;
        return 'id';
      },
    } as unknown as AiBudget;
    const gateway = {
      download: async () => ogg(Buffer.from([16 << 3]), 80),
      remux: async () => {
        throw new Error('conversion failed');
      },
      transcribe: async () => {
        transmitted = true;
        return 'unexpected';
      },
    } as unknown as VoiceGateway;
    const voice = new VoiceService(cfg, {} as Database, auth, budget, gateway);
    await expect(
      voice.transcribe(
        {
          ownerId: 'owner',
          requestId: 'request',
          sourceKey: 'request',
          receivedAt: new Date(),
          timezone: 'Asia/Tashkent',
        },
        voiceMetadata('file', 1, 100),
      ),
    ).rejects.toThrow('conversion failed');
    expect(reserved).toBe(false);
    expect(transmitted).toBe(false);
  });
});
