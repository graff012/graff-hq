import { Inject, Injectable, Optional } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UserError } from '../common/errors.js';

export const MAX_TELEGRAM_AUDIO_BYTES = 48 * 1024 * 1024;
export const TARGET_SEGMENT_BYTES = 42 * 1024 * 1024;

export const YOUTUBE_AUDIO_RUNNER = Symbol('YOUTUBE_AUDIO_RUNNER');
export const YOUTUBE_BINARIES = Symbol('YOUTUBE_BINARIES');

export interface YoutubeExtractOptions {
  bitrateKbps: number;
  maxHours: number;
  maxDownloadMb: number;
  timeoutMs: number;
  cookiesPath?: string;
}

export interface YoutubeAudioPart {
  filePath: string;
  fileName: string;
  partNumber: number;
  totalParts: number;
  durationSeconds: number;
  sizeBytes: number;
  title: string;
  performer: string;
  caption: string;
}

export interface YoutubeAudioResult {
  title: string;
  performer: string;
  durationSeconds: number;
  parts: YoutubeAudioPart[];
  cleanup: () => Promise<void>;
}

export interface YoutubeAudioRunner {
  extract(
    canonicalUrl: string,
    videoId: string,
    options: YoutubeExtractOptions,
    signal?: AbortSignal,
  ): Promise<YoutubeAudioResult>;
}

export interface YoutubeBinaries {
  ytDlp?: string;
  ffmpeg?: string;
  ffprobe?: string;
}

/** Compute MP3 segment duration in seconds staying comfortably under Telegram's 50 MB cap. */
export function computeSegmentSeconds(bitrateKbps: number): number {
  const bytesPerSecond = (bitrateKbps * 1000) / 8;
  return Math.max(300, Math.floor(TARGET_SEGMENT_BYTES / bytesPerSecond));
}

function sanitizeMetadataText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return [...raw]
    .map((char) => {
      const code = char.codePointAt(0)!;
      return code < 32 || code === 127 ? ' ' : char;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug || 'audio';
}

function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

interface CommandOutput {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runSubprocess(
  executable: string,
  args: string[],
  workDir: string,
  timeoutMs: number,
  missingError: () => UserError,
  signal?: AbortSignal,
  maxStdoutBytes = 4 * 1024 * 1024,
): Promise<CommandOutput> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(
        new UserError(
          'YOUTUBE_CANCELLED',
          'YouTube audio extraction was cancelled.',
        ),
      );
      return;
    }
    if (timeoutMs <= 0) {
      reject(
        new UserError(
          'YOUTUBE_TIMEOUT',
          'YouTube audio extraction timed out before finishing.',
        ),
      );
      return;
    }

    let settled = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const maxStderrBytes = 64 * 1024;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const child = spawn(executable, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { PATH: process.env.PATH ?? '', LANG: 'C', HOME: workDir },
    });

    const onAbort = (): void => {
      finishError(
        new UserError(
          'YOUTUBE_CANCELLED',
          'YouTube audio extraction was cancelled.',
        ),
      );
    };

    const cleanupListeners = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    const finishError = (error: UserError): void => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      child.kill('SIGKILL');
      reject(error);
    };

    const timer = setTimeout(() => {
      finishError(
        new UserError(
          'YOUTUBE_TIMEOUT',
          'YouTube audio extraction timed out before finishing.',
        ),
      );
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (error: NodeJS.ErrnoException) => {
      finishError(
        error.code === 'ENOENT'
          ? missingError()
          : new UserError(
              'YOUTUBE_SUBPROCESS_FAILED',
              'Could not run media extraction tool.',
            ),
      );
    });

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= maxStdoutBytes) return;
      const slice = chunk.subarray(0, maxStdoutBytes - stdoutBytes);
      stdoutBytes += slice.length;
      stdoutChunks.push(slice);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes >= maxStderrBytes) return;
      const slice = chunk.subarray(0, maxStderrBytes - stderrBytes);
      stderrBytes += slice.length;
      stderrChunks.push(slice);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });
  });
}

function mapYtDlpError(stderr: string, maxDownloadMb: number): UserError {
  if (/sign in to confirm|cookies|confirm you['’]?re not a bot/i.test(stderr)) {
    return new UserError(
      'YOUTUBE_AUTH_REQUIRED',
      'YouTube requested sign-in verification. Configure YOUTUBE_COOKIES_PATH to extract this video.',
    );
  }
  if (/file is larger than max-filesize|max-filesize/i.test(stderr)) {
    return new UserError(
      'YOUTUBE_TOO_LARGE',
      `Source audio exceeds the ${maxDownloadMb} MB download limit.`,
    );
  }
  if (
    /private video|video unavailable|has been removed|not available/i.test(
      stderr,
    )
  ) {
    return new UserError(
      'YOUTUBE_UNAVAILABLE',
      'This YouTube video is private or unavailable.',
    );
  }
  if (/live event|is live|premieres in/i.test(stderr)) {
    return new UserError(
      'YOUTUBE_LIVE_UNSUPPORTED',
      'Live streams cannot be extracted as podcast audio.',
    );
  }
  return new UserError(
    'YOUTUBE_DOWNLOAD_FAILED',
    'Could not download audio from YouTube.',
  );
}

@Injectable()
export class LocalYoutubeAudioRunner implements YoutubeAudioRunner {
  private readonly ytDlpBin: string;
  private readonly ffmpegBin: string;
  private readonly ffprobeBin: string;

  constructor(
    @Optional() @Inject(YOUTUBE_BINARIES) binaries?: YoutubeBinaries,
  ) {
    this.ytDlpBin = binaries?.ytDlp ?? 'yt-dlp';
    this.ffmpegBin = binaries?.ffmpeg ?? 'ffmpeg';
    this.ffprobeBin = binaries?.ffprobe ?? 'ffprobe';
  }

  async extract(
    canonicalUrl: string,
    videoId: string,
    options: YoutubeExtractOptions,
    signal?: AbortSignal,
  ): Promise<YoutubeAudioResult> {
    const workDir = await mkdtemp(join(tmpdir(), 'graff-hq-yt-'));
    let cleaned = false;
    const cleanup = async (): Promise<void> => {
      if (cleaned) return;
      cleaned = true;
      await rm(workDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
    };

    const deadlineAt = Date.now() + options.timeoutMs;
    const remainingMs = (): number => Math.max(0, deadlineAt - Date.now());
    const cookies = options.cookiesPath?.trim() ?? '';
    const cookiesArgs = cookies ? ['--cookies', cookies] : [];
    const ytDlpMissing = (): UserError =>
      new UserError(
        'YOUTUBE_YTDLP_MISSING',
        'YouTube audio requires yt-dlp installed on this host.',
      );
    const ffmpegMissing = (): UserError =>
      new UserError(
        'YOUTUBE_FFMPEG_MISSING',
        'YouTube audio requires ffmpeg installed on this host.',
      );

    try {
      // Step 1: Probe metadata without downloading.
      const metaOut = await runSubprocess(
        this.ytDlpBin,
        [
          '--dump-single-json',
          '--no-playlist',
          '--no-warnings',
          '--skip-download',
          ...cookiesArgs,
          '--',
          canonicalUrl,
        ],
        workDir,
        remainingMs(),
        ytDlpMissing,
        signal,
      );
      if (metaOut.code !== 0) {
        throw mapYtDlpError(metaOut.stderr, options.maxDownloadMb);
      }
      let meta: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(metaOut.stdout);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('INVALID_METADATA');
        }
        meta = parsed as Record<string, unknown>;
      } catch {
        throw new UserError(
          'YOUTUBE_METADATA_FAILED',
          'Could not read YouTube video metadata.',
        );
      }

      if (meta.is_live === true || meta.live_status === 'is_live') {
        throw new UserError(
          'YOUTUBE_LIVE_UNSUPPORTED',
          'Live streams cannot be extracted as podcast audio.',
        );
      }
      const rawDuration =
        typeof meta.duration === 'number' && Number.isFinite(meta.duration)
          ? meta.duration
          : 0;
      if (rawDuration > options.maxHours * 3600) {
        throw new UserError(
          'YOUTUBE_TOO_LONG',
          `This video exceeds the ${options.maxHours}-hour maximum duration.`,
        );
      }

      const safeTitle =
        sanitizeMetadataText(meta.title, 200) || `YouTube ${videoId}`;
      const performer =
        sanitizeMetadataText(meta.uploader, 100) ||
        sanitizeMetadataText(meta.channel, 100) ||
        'YouTube';

      // Step 2: Download best audio bounded by max-filesize.
      const downloadOut = await runSubprocess(
        this.ytDlpBin,
        [
          '--no-playlist',
          '--no-warnings',
          '--format',
          'bestaudio/best',
          '--max-filesize',
          `${options.maxDownloadMb}M`,
          '--output',
          join(workDir, 'source.%(ext)s'),
          ...cookiesArgs,
          '--',
          canonicalUrl,
        ],
        workDir,
        remainingMs(),
        ytDlpMissing,
        signal,
      );
      if (downloadOut.code !== 0) {
        throw mapYtDlpError(downloadOut.stderr, options.maxDownloadMb);
      }

      const dirEntries = await readdir(workDir);
      const sourceName = dirEntries.find(
        (name) =>
          name.startsWith('source.') &&
          !name.endsWith('.part') &&
          !name.endsWith('.ytdl'),
      );
      if (!sourceName) {
        if (
          /max-filesize/i.test(`${downloadOut.stdout}\n${downloadOut.stderr}`)
        ) {
          throw new UserError(
            'YOUTUBE_TOO_LARGE',
            `Source audio exceeds the ${options.maxDownloadMb} MB download limit.`,
          );
        }
        throw new UserError(
          'YOUTUBE_DOWNLOAD_FAILED',
          'Could not download audio from YouTube.',
        );
      }
      const sourcePath = join(workDir, sourceName);

      // Step 3: Transcode to mono MP3 and segment under Telegram's 50 MB upload cap.
      const segmentSeconds = computeSegmentSeconds(options.bitrateKbps);
      const ffmpegOut = await runSubprocess(
        this.ffmpegBin,
        [
          '-nostdin',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          sourcePath,
          '-vn',
          '-ac',
          '1',
          '-b:a',
          `${options.bitrateKbps}k`,
          '-c:a',
          'libmp3lame',
          '-f',
          'segment',
          '-segment_time',
          String(segmentSeconds),
          '-reset_timestamps',
          '1',
          join(workDir, 'part_%03d.mp3'),
        ],
        workDir,
        remainingMs(),
        ffmpegMissing,
        signal,
      );
      if (ffmpegOut.code !== 0) {
        throw new UserError(
          'YOUTUBE_TRANSCODE_FAILED',
          'Could not convert YouTube audio to MP3.',
        );
      }

      const partFiles = (await readdir(workDir))
        .filter((name) => /^part_\d{3}\.mp3$/.test(name))
        .sort();
      if (!partFiles.length) {
        throw new UserError(
          'YOUTUBE_TRANSCODE_FAILED',
          'Could not convert YouTube audio to MP3.',
        );
      }

      const partStats = await Promise.all(
        partFiles.map(async (name) => {
          const filePath = join(workDir, name);
          const info = await stat(filePath);
          return { name, filePath, sizeBytes: info.size };
        }),
      );

      let totalSizeBytes = 0;
      for (const item of partStats) {
        if (item.sizeBytes <= 0) {
          throw new UserError(
            'YOUTUBE_TRANSCODE_FAILED',
            'Produced an empty MP3 audio segment.',
          );
        }
        if (item.sizeBytes > MAX_TELEGRAM_AUDIO_BYTES) {
          throw new UserError(
            'YOUTUBE_PART_TOO_LARGE',
            'An audio segment exceeded Telegram’s upload size limit. Lower YOUTUBE_AUDIO_BITRATE_KBPS and try again.',
          );
        }
        totalSizeBytes += item.sizeBytes;
      }

      const totalParts = partStats.length;
      const slug = slugifyTitle(safeTitle);
      const bytesPerSecond = (options.bitrateKbps * 1000) / 8;
      const parts: YoutubeAudioPart[] = [];
      let probedDurationSum = 0;

      for (const [index, item] of partStats.entries()) {
        const partNumber = index + 1;
        let partDuration = 0;
        try {
          const probe = await runSubprocess(
            this.ffprobeBin,
            [
              '-v',
              'error',
              '-show_entries',
              'format=duration',
              '-of',
              'default=noprint_wrappers=1:nokey=1',
              item.filePath,
            ],
            workDir,
            Math.min(10000, Math.max(1000, remainingMs())),
            () =>
              new UserError(
                'YOUTUBE_FFPROBE_MISSING',
                'ffprobe is not installed.',
              ),
            signal,
            1024,
          );
          if (probe.code === 0) {
            const parsed = Number.parseFloat(probe.stdout.trim());
            if (Number.isFinite(parsed) && parsed > 0) {
              partDuration = Math.round(parsed);
            }
          }
        } catch (error) {
          if (
            error instanceof UserError &&
            (error.code === 'YOUTUBE_CANCELLED' ||
              error.code === 'YOUTUBE_TIMEOUT')
          ) {
            throw error;
          }
        }
        if (partDuration <= 0) {
          partDuration =
            totalSizeBytes > 0 && rawDuration > 0
              ? Math.max(
                  1,
                  Math.round((item.sizeBytes / totalSizeBytes) * rawDuration),
                )
              : Math.max(1, Math.round(item.sizeBytes / bytesPerSecond));
        }
        probedDurationSum += partDuration;

        const title =
          totalParts === 1
            ? safeTitle
            : `[${partNumber}/${totalParts}] ${safeTitle}`;
        const fileName =
          totalParts === 1
            ? `${slug}-${videoId}.mp3`
            : `${slug}-${videoId}-part${partNumber}of${totalParts}.mp3`;
        const caption =
          totalParts === 1
            ? `${safeTitle} (${formatDuration(partDuration)})`
            : `Part ${partNumber}/${totalParts} — ${safeTitle}`;

        parts.push({
          filePath: item.filePath,
          fileName,
          partNumber,
          totalParts,
          durationSeconds: partDuration,
          sizeBytes: item.sizeBytes,
          title,
          performer,
          caption,
        });
      }

      const durationSeconds =
        rawDuration > 0 ? Math.round(rawDuration) : probedDurationSum;

      return {
        title: safeTitle,
        performer,
        durationSeconds,
        parts,
        cleanup,
      };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }
}
