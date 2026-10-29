import 'reflect-metadata';
import { spawnSync } from 'node:child_process';
import { remuxOpusToWebm } from '../src/telegram/voice-remux.js';
import { opusDurationSeconds } from '../src/telegram/voice-format.js';

test('reports missing ffmpeg without exposing system errors', async () => {
  await expect(
    remuxOpusToWebm(Buffer.from('test'), 10000, '/nonexistent/graff-ffmpeg'),
  ).rejects.toMatchObject({ code: 'VOICE_FFMPEG_MISSING' });
});

const available =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
(available ? describe : describe.skip)('local ffmpeg WebM remux', () => {
  let recording: Buffer;
  beforeAll(() => {
    const generated = spawnSync('ffmpeg', [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-c:a',
      'libopus',
      '-f',
      'ogg',
      'pipe:1',
    ]);
    expect(generated.status).toBe(0);
    recording = generated.stdout;
  });
  test('repackages a real recording as WebM containing Opus', async () => {
    expect(opusDurationSeconds(recording, 120)).toBeGreaterThan(0);
    const webm = await remuxOpusToWebm(recording, 100000);
    expect(webm.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
    expect(webm.includes(Buffer.from('OpusHead'))).toBe(true);
  });
  test('rejects output that exceeds the bound and an invalid input', async () => {
    await expect(remuxOpusToWebm(recording, 4)).rejects.toMatchObject({
      code: 'VOICE_CONVERSION',
    });
    await expect(
      remuxOpusToWebm(Buffer.from('not ogg'), 10000),
    ).rejects.toMatchObject({ code: 'VOICE_CONVERSION' });
  });
  test('terminates a conversion when its deadline expires', async () => {
    await expect(
      remuxOpusToWebm(recording, 100000, 'ffmpeg', 1),
    ).rejects.toMatchObject({ code: 'VOICE_CONVERSION' });
  });
});
