import { execFile } from 'node:child_process';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { LocalXVideoRunner } from '../src/media/x-video-runner.js';
import {
  extractBareXVideoUrl,
  parseXVideoCommand,
  parseXVideoUrl,
} from '../src/media/x-video-url.js';
import { makeConfig } from './helpers.js';

const execFileAsync = promisify(execFile);

describe('x-video-url', () => {
  test.each([
    ['https://x.com/jack/status/20', '20', 'https://x.com/i/status/20'],
    [
      'https://www.x.com/OpenAI/status/1876543210987654321?s=20&t=abc',
      '1876543210987654321',
      'https://x.com/i/status/1876543210987654321',
    ],
    [
      'https://mobile.x.com/user_1/status/1234567890/video/1/',
      '1234567890',
      'https://x.com/i/status/1234567890',
    ],
    [
      'https://twitter.com/Twitter/statuses/123456789012345',
      '123456789012345',
      'https://x.com/i/status/123456789012345',
    ],
    [
      'https://www.twitter.com/i/status/9876543210',
      '9876543210',
      'https://x.com/i/status/9876543210',
    ],
    [
      'https://mobile.twitter.com/i/web/status/555666777888/video/2',
      '555666777888',
      'https://x.com/i/status/555666777888',
    ],
    [
      'https://fxtwitter.com/dev_user/status/444555666',
      '444555666',
      'https://x.com/i/status/444555666',
    ],
    [
      'https://vxtwitter.com/dev_user/status/444555667/video/3',
      '444555667',
      'https://x.com/i/status/444555667',
    ],
    [
      'https://fixupx.com/dev_user/status/444555668',
      '444555668',
      'https://x.com/i/status/444555668',
    ],
  ])('parses valid X URL %s', (raw, statusId, canonicalUrl) => {
    expect(parseXVideoUrl(raw)).toEqual({ statusId, canonicalUrl });
  });

  test.each([
    '',
    '   ',
    'not a url',
    `https://x.com/user/status/${'1'.repeat(2050)}`,
    'http://x.com/user/status/123456',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pass@x.com/user/status/123456',
    'https://x.com:8443/user/status/123456',
    'https://evil.com/user/status/123456',
    'https://x.com.evil.com/user/status/123456',
    'https://127.0.0.1/user/status/123456',
    'https://169.254.169.254/user/status/123456',
    'https://x.com/user/status/123456/photo/1',
    'https://x.com/user/status/123456/video/0',
    'https://x.com/user/status/123456/video/10',
    'https://x.com/user',
    'https://x.com/explore',
    'https://x.com/search?q=ai',
    'https://x.com/i/spaces/1abc',
    'https://x.com/user/status/012345',
    'https://x.com/user/status/abc123',
    'https://x.com/user/status/123456789012345678901',
    'https://x.com/bad-handle/status/123456',
    'https://x.com/handle_over_15ch/status/123456',
    'https://x.com/user/status/123456 extra',
  ])('rejects invalid or non-X-video URL %s', (raw) => {
    expect(parseXVideoUrl(raw)).toBeNull();
  });

  test('detects bare X URLs only without surrounding text or commands', () => {
    expect(
      extractBareXVideoUrl('  https://x.com/jack/status/123456  '),
    ).toEqual({
      statusId: '123456',
      canonicalUrl: 'https://x.com/i/status/123456',
    });
    expect(
      extractBareXVideoUrl('watch https://x.com/jack/status/123456'),
    ).toBeNull();
    expect(
      extractBareXVideoUrl('/xvideo https://x.com/jack/status/123456'),
    ).toBeNull();
    expect(
      extractBareXVideoUrl('https://example.com/jack/status/123456'),
    ).toBeNull();
  });

  test('parses /xvideo commands', () => {
    expect(parseXVideoCommand('/xvideo')).toEqual({ kind: 'usage' });
    expect(parseXVideoCommand('/xvideo@graff_bot   ')).toEqual({
      kind: 'usage',
    });
    expect(parseXVideoCommand('/xvideo status')).toEqual({ kind: 'status' });
    expect(parseXVideoCommand('/xvideo@graff_bot STATUS')).toEqual({
      kind: 'status',
    });
    expect(
      parseXVideoCommand('/xvideo https://x.com/jack/status/123456'),
    ).toEqual({
      kind: 'extract',
      rawUrl: 'https://x.com/jack/status/123456',
    });
    expect(parseXVideoCommand('/xvideostatus')).toBeNull();
    expect(parseXVideoCommand('https://x.com/jack/status/123456')).toBeNull();
  });
});

describe('X_VIDEO_* configuration', () => {
  test('validates defaults, overrides, and rejects unsafe cookies paths', () => {
    const defaults = makeConfig();
    expect(defaults.values.X_VIDEO_ENABLED).toBe(false);
    expect(defaults.values.X_VIDEO_MAX_MINUTES).toBe(30);
    expect(defaults.values.X_VIDEO_MAX_DOWNLOAD_MB).toBe(250);
    expect(defaults.values.X_VIDEO_TIMEOUT_MS).toBe(600000);
    expect(defaults.values.X_VIDEO_COOKIES_PATH).toBe('');

    const configured = makeConfig({
      X_VIDEO_ENABLED: 'true',
      X_VIDEO_MAX_MINUTES: '45',
      X_VIDEO_MAX_DOWNLOAD_MB: '400',
      X_VIDEO_TIMEOUT_MS: '120000',
      X_VIDEO_COOKIES_PATH: '  data/credentials/x-cookies.txt  ',
    });
    expect(configured.values.X_VIDEO_ENABLED).toBe(true);
    expect(configured.values.X_VIDEO_MAX_MINUTES).toBe(45);
    expect(configured.values.X_VIDEO_MAX_DOWNLOAD_MB).toBe(400);
    expect(configured.values.X_VIDEO_TIMEOUT_MS).toBe(120000);
    expect(configured.values.X_VIDEO_COOKIES_PATH).toBe(
      'data/credentials/x-cookies.txt',
    );

    expect(() =>
      makeConfig({ X_VIDEO_COOKIES_PATH: '../secret/x-cookies.txt' }),
    ).toThrow('X_VIDEO_COOKIES_PATH');
    expect(() => makeConfig({ X_VIDEO_COOKIES_PATH: 'cookies\n.txt' })).toThrow(
      'X_VIDEO_COOKIES_PATH',
    );
    expect(() => makeConfig({ X_VIDEO_MAX_MINUTES: '0' })).toThrow(
      'X_VIDEO_MAX_MINUTES',
    );
    expect(() => makeConfig({ X_VIDEO_MAX_DOWNLOAD_MB: '10' })).toThrow(
      'X_VIDEO_MAX_DOWNLOAD_MB',
    );
    expect(() => makeConfig({ X_VIDEO_TIMEOUT_MS: '1000' })).toThrow(
      'X_VIDEO_TIMEOUT_MS',
    );
  });
});

describe('LocalXVideoRunner', () => {
  const defaultOpts = {
    maxMinutes: 30,
    maxDownloadMb: 250,
    timeoutMs: 30000,
  };

  test('supports fast H.264/AAC MP4 remux, non-H.264 transcode, and multi-video tweets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'graff-xvid-media-'));
    try {
      const sampleH264Mp4 = join(dir, 'sample-h264.mp4');
      await execFileAsync('ffmpeg', [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=320x240:rate=15',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        sampleH264Mp4,
      ]);

      const sampleMkv = join(dir, 'sample-mpeg4.mkv');
      await execFileAsync('ffmpeg', [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=320x240:rate=15',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        '-c:v',
        'mpeg4',
        '-c:a',
        'mp2',
        '-shortest',
        sampleMkv,
      ]);

      // 1. Fast remux path
      const ytRemux = join(dir, 'yt-remux.sh');
      await writeFile(
        ytRemux,
        [
          '#!/bin/sh',
          'for arg in "$@"; do',
          '  if [ "$arg" = "--skip-download" ]; then',
          '    echo \'{"title":"Fast Clip","uploader":"@tester","duration":1}\'',
          '    exit 0',
          '  fi',
          'done',
          'for arg in "$@"; do',
          '  case "$arg" in',
          `    */source_*) dir=$(dirname "$arg"); cp "${sampleH264Mp4}" "$dir/source_01.mp4"; exit 0 ;;`,
          '  esac',
          'done',
          'exit 1',
        ].join('\n'),
      );
      await chmod(ytRemux, 0o755);

      const remuxRunner = new LocalXVideoRunner({ ytDlp: ytRemux });
      const remuxResult = await remuxRunner.extract(
        'https://x.com/i/status/123456',
        '123456',
        defaultOpts,
      );
      try {
        expect(remuxResult.title).toBe('Fast Clip');
        expect(remuxResult.author).toBe('@tester');
        expect(remuxResult.parts).toHaveLength(1);
        expect(remuxResult.parts[0]).toMatchObject({
          fileName: 'fast-clip-123456.mp4',
          partNumber: 1,
          totalParts: 1,
          width: 320,
          height: 240,
          durationSeconds: 1,
        });
        expect(
          (await stat(remuxResult.parts[0]!.filePath)).size,
        ).toBeGreaterThan(0);
      } finally {
        await remuxResult.cleanup();
      }

      // 2. Transcode path (MKV / MPEG4 -> MP4 H.264/AAC)
      const ytTrans = join(dir, 'yt-trans.sh');
      await writeFile(
        ytTrans,
        [
          '#!/bin/sh',
          'for arg in "$@"; do',
          '  if [ "$arg" = "--skip-download" ]; then',
          '    echo \'{"title":"Transcode Clip","uploader":"@tester","duration":1}\'',
          '    exit 0',
          '  fi',
          'done',
          'for arg in "$@"; do',
          '  case "$arg" in',
          `    */source_*) dir=$(dirname "$arg"); cp "${sampleMkv}" "$dir/source_01.mkv"; exit 0 ;;`,
          '  esac',
          'done',
          'exit 1',
        ].join('\n'),
      );
      await chmod(ytTrans, 0o755);

      const transRunner = new LocalXVideoRunner({ ytDlp: ytTrans });
      const transResult = await transRunner.extract(
        'https://x.com/i/status/234567',
        '234567',
        defaultOpts,
      );
      try {
        expect(transResult.parts).toHaveLength(1);
        expect(transResult.parts[0]).toMatchObject({
          fileName: 'transcode-clip-234567.mp4',
          partNumber: 1,
          totalParts: 1,
          width: 320,
          height: 240,
        });
      } finally {
        await transResult.cleanup();
      }

      // 3. Multi-video tweet (2 entries)
      const ytMulti = join(dir, 'yt-multi.sh');
      await writeFile(
        ytMulti,
        [
          '#!/bin/sh',
          'for arg in "$@"; do',
          '  if [ "$arg" = "--skip-download" ]; then',
          '    echo \'{"title":"Multi Video Post","uploader":"@multi","entries":[{"duration":1},{"duration":1}]}\'',
          '    exit 0',
          '  fi',
          'done',
          'for arg in "$@"; do',
          '  case "$arg" in',
          `    */source_*) dir=$(dirname "$arg"); cp "${sampleH264Mp4}" "$dir/source_01.mp4"; cp "${sampleH264Mp4}" "$dir/source_02.mp4"; exit 0 ;;`,
          '  esac',
          'done',
          'exit 1',
        ].join('\n'),
      );
      await chmod(ytMulti, 0o755);

      const multiRunner = new LocalXVideoRunner({ ytDlp: ytMulti });
      const multiResult = await multiRunner.extract(
        'https://x.com/i/status/345678',
        '345678',
        defaultOpts,
      );
      try {
        expect(multiResult.parts).toHaveLength(2);
        expect(multiResult.parts[0]).toMatchObject({
          fileName: 'multi-video-post-345678-part1of2.mp4',
          partNumber: 1,
          totalParts: 2,
          caption: 'Part 1/2 — Multi Video Post',
        });
        expect(multiResult.parts[1]).toMatchObject({
          fileName: 'multi-video-post-345678-part2of2.mp4',
          partNumber: 2,
          totalParts: 2,
          caption: 'Part 2/2 — Multi Video Post',
        });
      } finally {
        await multiResult.cleanup();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('maps missing binaries, yt-dlp errors, duration, live, abort, and timeout cleanly', async () => {
    const missingYt = new LocalXVideoRunner({
      ytDlp: '/nonexistent/graff-yt-dlp',
    });
    await expect(
      missingYt.extract('https://x.com/i/status/1', '1', defaultOpts),
    ).rejects.toMatchObject({ code: 'X_VIDEO_YTDLP_MISSING' });

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      missingYt.extract(
        'https://x.com/i/status/1',
        '1',
        defaultOpts,
        preAborted.signal,
      ),
    ).rejects.toMatchObject({ code: 'X_VIDEO_CANCELLED' });

    const dir = await mkdtemp(join(tmpdir(), 'graff-xvid-err-'));
    try {
      const makeErrScript = async (name: string, body: string) => {
        const script = join(dir, name);
        await writeFile(script, `#!/bin/sh\n${body}\n`);
        await chmod(script, 0o755);
        return new LocalXVideoRunner({ ytDlp: script });
      };

      const noMedia = await makeErrScript(
        'no-media.sh',
        'echo "ERROR: [twitter] 1: No video could be found in this tweet" >&2\nexit 1',
      );
      await expect(
        noMedia.extract('https://x.com/i/status/1', '1', defaultOpts),
      ).rejects.toMatchObject({ code: 'X_VIDEO_NO_MEDIA' });

      const emptyFormats = await makeErrScript(
        'empty-formats.sh',
        'echo \'{"title":"Photo post","formats":[]}\'',
      );
      await expect(
        emptyFormats.extract('https://x.com/i/status/1', '1', defaultOpts),
      ).rejects.toMatchObject({ code: 'X_VIDEO_NO_MEDIA' });

      const authErr = await makeErrScript(
        'auth.sh',
        'echo "ERROR: NSFW tweet requires cookies /secret/token999" >&2\nexit 1',
      );
      await expect(
        authErr.extract('https://x.com/i/status/1', '1', defaultOpts),
      ).rejects.toMatchObject({
        code: 'X_VIDEO_AUTH_REQUIRED',
        friendly: expect.not.stringContaining('/secret/token999'),
      });

      const unavailErr = await makeErrScript(
        'unavail.sh',
        'echo "ERROR: This post is from a suspended or protected account" >&2\nexit 1',
      );
      await expect(
        unavailErr.extract('https://x.com/i/status/1', '1', defaultOpts),
      ).rejects.toMatchObject({ code: 'X_VIDEO_UNAVAILABLE' });

      const tooLargeErr = await makeErrScript(
        'large.sh',
        'echo "ERROR: File is larger than max-filesize" >&2\nexit 1',
      );
      await expect(
        tooLargeErr.extract('https://x.com/i/status/1', '1', defaultOpts),
      ).rejects.toMatchObject({ code: 'X_VIDEO_TOO_LARGE' });

      const liveMeta = await makeErrScript(
        'live.sh',
        'echo \'{"title":"Live space","is_live":true,"duration":60}\'',
      );
      await expect(
        liveMeta.extract('https://x.com/i/status/1', '1', defaultOpts),
      ).rejects.toMatchObject({ code: 'X_VIDEO_LIVE_UNSUPPORTED' });

      const tooLong = await makeErrScript(
        'long.sh',
        'echo \'{"title":"Long video","is_live":false,"duration":2400}\'',
      );
      await expect(
        tooLong.extract('https://x.com/i/status/1', '1', defaultOpts),
      ).rejects.toMatchObject({ code: 'X_VIDEO_TOO_LONG' });

      const slowScript = await makeErrScript('slow.sh', 'sleep 5');
      await expect(
        slowScript.extract('https://x.com/i/status/1', '1', {
          ...defaultOpts,
          timeoutMs: 50,
        }),
      ).rejects.toMatchObject({ code: 'X_VIDEO_TIMEOUT' });

      const okDownload = join(dir, 'ok-dl.sh');
      await writeFile(
        okDownload,
        [
          '#!/bin/sh',
          'for arg in "$@"; do',
          '  if [ "$arg" = "--skip-download" ]; then',
          '    echo \'{"title":"Clip","duration":5}\'',
          '    exit 0',
          '  fi',
          'done',
          'for arg in "$@"; do',
          '  case "$arg" in',
          '    */source_*) dir=$(dirname "$arg"); echo "vid" > "$dir/source_01.mp4"; exit 0 ;;',
          '  esac',
          'done',
          'exit 1',
        ].join('\n'),
      );
      await chmod(okDownload, 0o755);

      const missingFfprobe = new LocalXVideoRunner({
        ytDlp: okDownload,
        ffprobe: '/nonexistent/graff-ffprobe',
      });
      await expect(
        missingFfprobe.extract('https://x.com/i/status/1', '1', defaultOpts),
      ).rejects.toMatchObject({ code: 'X_VIDEO_FFPROBE_MISSING' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
