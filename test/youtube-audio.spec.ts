import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LocalYoutubeAudioRunner,
  MAX_TELEGRAM_AUDIO_BYTES,
  computeSegmentSeconds,
} from '../src/media/youtube-runner.js';
import {
  extractBareYoutubeUrl,
  parseYoutubeAudioCommand,
  parseYoutubeUrl,
} from '../src/media/youtube-url.js';
import { makeConfig } from './helpers.js';

describe('youtube-url', () => {
  test.each([
    [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    ],
    [
      'https://youtube.com/watch?v=abc_DEF-123&t=42s',
      'abc_DEF-123',
      'https://www.youtube.com/watch?v=abc_DEF-123',
    ],
    [
      'https://m.youtube.com/watch?v=12345678901',
      '12345678901',
      'https://www.youtube.com/watch?v=12345678901',
    ],
    [
      'https://music.youtube.com/watch?v=_-09AZaz123&list=RD123',
      '_-09AZaz123',
      'https://www.youtube.com/watch?v=_-09AZaz123',
    ],
    [
      'https://youtu.be/dQw4w9WgXcQ?si=tracking',
      'dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    ],
    [
      'https://www.youtube.com/live/dQw4w9WgXcQ?feature=share',
      'dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    ],
    [
      'https://www.youtube.com/shorts/dQw4w9WgXcQ',
      'dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    ],
  ])('parses valid YouTube URL %s', (raw, videoId, canonicalUrl) => {
    expect(parseYoutubeUrl(raw)).toEqual({ videoId, canonicalUrl });
  });

  test.each([
    '',
    '   ',
    'not a url',
    'http://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ',
    'https://evil.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
    'https://127.0.0.1/watch?v=dQw4w9WgXcQ',
    'https://169.254.169.254/latest/meta-data',
    'https://youtu.be/dQw4w9WgXcQ/extra',
    'https://www.youtube.com/playlist?list=PL12345',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/watch?v=toolong123456',
    'https://www.youtube.com/watch?v=bad!char123',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&v=abc_DEF-123',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ extra',
  ])('rejects invalid or non-YouTube URL %s', (raw) => {
    expect(parseYoutubeUrl(raw)).toBeNull();
  });

  test('detects bare YouTube URLs only without surrounding text or commands', () => {
    expect(extractBareYoutubeUrl('  https://youtu.be/dQw4w9WgXcQ  ')).toEqual({
      videoId: 'dQw4w9WgXcQ',
      canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
    expect(
      extractBareYoutubeUrl('listen to https://youtu.be/dQw4w9WgXcQ'),
    ).toBeNull();
    expect(
      extractBareYoutubeUrl('/ytaudio https://youtu.be/dQw4w9WgXcQ'),
    ).toBeNull();
    expect(extractBareYoutubeUrl('https://example.com/video')).toBeNull();
  });

  test('parses /ytaudio commands', () => {
    expect(parseYoutubeAudioCommand('/ytaudio')).toEqual({ kind: 'usage' });
    expect(parseYoutubeAudioCommand('/ytaudio@graff_bot   ')).toEqual({
      kind: 'usage',
    });
    expect(parseYoutubeAudioCommand('/ytaudio status')).toEqual({
      kind: 'status',
    });
    expect(parseYoutubeAudioCommand('/ytaudio@graff_bot STATUS')).toEqual({
      kind: 'status',
    });
    expect(
      parseYoutubeAudioCommand('/ytaudio https://youtu.be/dQw4w9WgXcQ'),
    ).toEqual({
      kind: 'extract',
      rawUrl: 'https://youtu.be/dQw4w9WgXcQ',
    });
    expect(parseYoutubeAudioCommand('/ytaudiostatus')).toBeNull();
    expect(parseYoutubeAudioCommand('https://youtu.be/dQw4w9WgXcQ')).toBeNull();
  });
});

describe('computeSegmentSeconds & configuration', () => {
  test.each([24, 48, 64, 96, 128])(
    'keeps segment target below Telegram 50 MB upload cap at %d kbps',
    (bitrateKbps) => {
      const seconds = computeSegmentSeconds(bitrateKbps);
      const estimatedBytes = seconds * ((bitrateKbps * 1000) / 8);
      expect(seconds).toBeGreaterThanOrEqual(300);
      expect(estimatedBytes).toBeLessThanOrEqual(45 * 1024 * 1024);
      expect(estimatedBytes).toBeLessThan(MAX_TELEGRAM_AUDIO_BYTES);
    },
  );

  test('computeSegmentSeconds yields ~7340s at default 48 kbps', () => {
    expect(computeSegmentSeconds(48)).toBe(7340);
  });

  test('validates YOUTUBE_* environment configuration safely', () => {
    const defaults = makeConfig();
    expect(defaults.values.YOUTUBE_AUDIO_ENABLED).toBe(false);
    expect(defaults.values.YOUTUBE_AUDIO_BITRATE_KBPS).toBe(48);
    expect(defaults.values.YOUTUBE_AUDIO_MAX_HOURS).toBe(6);
    expect(defaults.values.YOUTUBE_AUDIO_MAX_DOWNLOAD_MB).toBe(600);
    expect(defaults.values.YOUTUBE_AUDIO_TIMEOUT_MS).toBe(1800000);
    expect(defaults.values.YOUTUBE_COOKIES_PATH).toBe('');

    const configured = makeConfig({
      YOUTUBE_AUDIO_ENABLED: 'true',
      YOUTUBE_AUDIO_BITRATE_KBPS: '64',
      YOUTUBE_COOKIES_PATH: '  data/credentials/youtube-cookies.txt  ',
    });
    expect(configured.values.YOUTUBE_AUDIO_ENABLED).toBe(true);
    expect(configured.values.YOUTUBE_AUDIO_BITRATE_KBPS).toBe(64);
    expect(configured.values.YOUTUBE_COOKIES_PATH).toBe(
      'data/credentials/youtube-cookies.txt',
    );

    expect(() =>
      makeConfig({ YOUTUBE_COOKIES_PATH: '../secret/cookies.txt' }),
    ).toThrow('YOUTUBE_COOKIES_PATH');
    expect(() => makeConfig({ YOUTUBE_COOKIES_PATH: 'cookies\n.txt' })).toThrow(
      'YOUTUBE_COOKIES_PATH',
    );
  });
});

describe('LocalYoutubeAudioRunner', () => {
  test('reports missing yt-dlp cleanly without exposing system details', async () => {
    const runner = new LocalYoutubeAudioRunner({
      ytDlp: '/nonexistent/graff-yt-dlp',
      ffmpeg: '/nonexistent/graff-ffmpeg',
    });
    await expect(
      runner.extract(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        'dQw4w9WgXcQ',
        {
          bitrateKbps: 48,
          maxHours: 6,
          maxDownloadMb: 600,
          timeoutMs: 10000,
        },
      ),
    ).rejects.toMatchObject({ code: 'YOUTUBE_YTDLP_MISSING' });
  });

  test('rejects live streams, excessive durations, missing ffmpeg, and scrubs raw stderr', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'graff-yt-test-'));
    try {
      const liveScript = join(dir, 'yt-live.sh');
      await writeFile(
        liveScript,
        '#!/bin/sh\necho \'{"title":"Live Pod","is_live":true,"duration":100}\'\n',
      );
      await chmod(liveScript, 0o755);

      const liveRunner = new LocalYoutubeAudioRunner({ ytDlp: liveScript });
      await expect(
        liveRunner.extract(
          'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          'dQw4w9WgXcQ',
          {
            bitrateKbps: 48,
            maxHours: 6,
            maxDownloadMb: 600,
            timeoutMs: 10000,
          },
        ),
      ).rejects.toMatchObject({ code: 'YOUTUBE_LIVE_UNSUPPORTED' });

      const longScript = join(dir, 'yt-long.sh');
      await writeFile(
        longScript,
        '#!/bin/sh\necho \'{"title":"Ultra Long","is_live":false,"duration":30000}\'\n',
      );
      await chmod(longScript, 0o755);

      const longRunner = new LocalYoutubeAudioRunner({ ytDlp: longScript });
      await expect(
        longRunner.extract(
          'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          'dQw4w9WgXcQ',
          {
            bitrateKbps: 48,
            maxHours: 6,
            maxDownloadMb: 600,
            timeoutMs: 10000,
          },
        ),
      ).rejects.toMatchObject({ code: 'YOUTUBE_TOO_LONG' });

      const authErrScript = join(dir, 'yt-auth.sh');
      await writeFile(
        authErrScript,
        '#!/bin/sh\necho "ERROR: Sign in to confirm you are not a bot /secret/path/token123" >&2\nexit 1\n',
      );
      await chmod(authErrScript, 0o755);

      const authRunner = new LocalYoutubeAudioRunner({ ytDlp: authErrScript });
      await expect(
        authRunner.extract(
          'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          'dQw4w9WgXcQ',
          {
            bitrateKbps: 48,
            maxHours: 6,
            maxDownloadMb: 600,
            timeoutMs: 10000,
          },
        ),
      ).rejects.toMatchObject({
        code: 'YOUTUBE_AUTH_REQUIRED',
        friendly: expect.not.stringContaining('/secret/path/token123'),
      });

      const downloadOkScript = join(dir, 'yt-ok.sh');
      await writeFile(
        downloadOkScript,
        [
          '#!/bin/sh',
          'for arg in "$@"; do',
          '  if [ "$arg" = "--skip-download" ]; then',
          '    echo \'{"title":"Podcast Episode","uploader":"Host","is_live":false,"duration":120}\'',
          '    exit 0',
          '  fi',
          'done',
          'for arg in "$@"; do',
          '  case "$arg" in',
          '    */source.*) echo "audio" > "${arg%.*}".webm; exit 0 ;;',
          '  esac',
          'done',
          'exit 1',
        ].join('\n'),
      );
      await chmod(downloadOkScript, 0o755);

      const noFfmpegRunner = new LocalYoutubeAudioRunner({
        ytDlp: downloadOkScript,
        ffmpeg: '/nonexistent/graff-ffmpeg',
      });
      await expect(
        noFfmpegRunner.extract(
          'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          'dQw4w9WgXcQ',
          {
            bitrateKbps: 48,
            maxHours: 6,
            maxDownloadMb: 600,
            timeoutMs: 10000,
          },
        ),
      ).rejects.toMatchObject({ code: 'YOUTUBE_FFMPEG_MISSING' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
