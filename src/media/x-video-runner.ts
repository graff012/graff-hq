import { Inject, Injectable, Optional } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UserError } from '../common/errors.js';

export const MAX_TELEGRAM_VIDEO_BYTES = 48 * 1024 * 1024;
export const TARGET_VIDEO_SEGMENT_BYTES = 42 * 1024 * 1024;
export const MAX_X_VIDEOS_PER_POST = 4;

export const X_VIDEO_RUNNER = Symbol('X_VIDEO_RUNNER');
export const X_VIDEO_BINARIES = Symbol('X_VIDEO_BINARIES');

export interface XVideoExtractOptions {
  maxMinutes: number;
  maxDownloadMb: number;
  timeoutMs: number;
  cookiesPath?: string;
}

export interface XVideoPart {
  filePath: string;
  fileName: string;
  partNumber: number;
  totalParts: number;
  durationSeconds: number;
  width?: number;
  height?: number;
  sizeBytes: number;
  caption: string;
}

export interface XVideoResult {
  title: string;
  author: string;
  durationSeconds: number;
  parts: XVideoPart[];
  cleanup: () => Promise<void>;
}

export interface XVideoRunner {
  extract(
    canonicalUrl: string,
    statusId: string,
    options: XVideoExtractOptions,
    signal?: AbortSignal,
  ): Promise<XVideoResult>;
}

export interface XVideoBinaries {
  ytDlp?: string;
  ffmpeg?: string;
  ffprobe?: string;
}

interface ProbeStream {
  codec_type?: unknown;
  codec_name?: unknown;
  width?: unknown;
  height?: unknown;
  duration?: unknown;
}

interface ProbeFormat {
  duration?: unknown;
  format_name?: unknown;
}

interface MediaProbe {
  durationSeconds: number;
  width?: number;
  height?: number;
  vcodec?: string;
  acodec?: string;
  isMp4Container: boolean;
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
  return slug || 'x-video';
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

function parsePositiveNumber(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === 'string') {
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

function parsePositiveInt(raw: unknown): number | undefined {
  const num = parsePositiveNumber(raw);
  return num > 0 ? Math.round(num) : undefined;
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
        new UserError('X_VIDEO_CANCELLED', 'X video download was cancelled.'),
      );
      return;
    }
    if (timeoutMs <= 0) {
      reject(
        new UserError(
          'X_VIDEO_TIMEOUT',
          'X video download timed out before finishing.',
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
        new UserError('X_VIDEO_CANCELLED', 'X video download was cancelled.'),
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
          'X_VIDEO_TIMEOUT',
          'X video download timed out before finishing.',
        ),
      );
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (error: NodeJS.ErrnoException) => {
      finishError(
        error.code === 'ENOENT'
          ? missingError()
          : new UserError(
              'X_VIDEO_SUBPROCESS_FAILED',
              'Could not run video download tool.',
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
  if (
    /no video could be found|there['’]?s no video|does not contain.*video|no video formats/i.test(
      stderr,
    )
  ) {
    return new UserError(
      'X_VIDEO_NO_MEDIA',
      'This X post does not contain a downloadable video.',
    );
  }
  if (/live event|is live|live stream|broadcast/i.test(stderr)) {
    return new UserError(
      'X_VIDEO_LIVE_UNSUPPORTED',
      'Live broadcasts on X cannot be downloaded.',
    );
  }
  if (
    /sign in|log in|login|authenticate|age[- ]?restricted|nsfw|cookies|registered users|adult content/i.test(
      stderr,
    )
  ) {
    return new UserError(
      'X_VIDEO_AUTH_REQUIRED',
      'X requested authentication or cookies for this post. Configure X_VIDEO_COOKIES_PATH to download it.',
    );
  }
  if (/file is larger than max-filesize|max-filesize/i.test(stderr)) {
    return new UserError(
      'X_VIDEO_TOO_LARGE',
      `Source video exceeds the ${maxDownloadMb} MB download limit.`,
    );
  }
  if (
    /deleted|protected|suspended|unavailable|does not exist|not found|has been removed|not available/i.test(
      stderr,
    )
  ) {
    return new UserError(
      'X_VIDEO_UNAVAILABLE',
      'This X post is deleted, protected, or unavailable.',
    );
  }
  return new UserError(
    'X_VIDEO_DOWNLOAD_FAILED',
    'Could not download video from X.',
  );
}

function hasVideoFormat(entry: Record<string, unknown>): boolean {
  if (!Array.isArray(entry.formats)) return true;
  if (entry.formats.length === 0) return false;
  return entry.formats.some((fmt) => {
    if (!fmt || typeof fmt !== 'object') return false;
    const vcodec = (fmt as Record<string, unknown>).vcodec;
    return vcodec !== 'none';
  });
}

@Injectable()
export class LocalXVideoRunner implements XVideoRunner {
  private readonly ytDlpBin: string;
  private readonly ffmpegBin: string;
  private readonly ffprobeBin: string;

  constructor(@Optional() @Inject(X_VIDEO_BINARIES) binaries?: XVideoBinaries) {
    this.ytDlpBin = binaries?.ytDlp ?? 'yt-dlp';
    this.ffmpegBin = binaries?.ffmpeg ?? 'ffmpeg';
    this.ffprobeBin = binaries?.ffprobe ?? 'ffprobe';
  }

  private async probeMedia(
    filePath: string,
    workDir: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<MediaProbe> {
    const probeOut = await runSubprocess(
      this.ffprobeBin,
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      workDir,
      Math.min(15000, Math.max(1000, timeoutMs)),
      () =>
        new UserError(
          'X_VIDEO_FFPROBE_MISSING',
          'X video download requires ffprobe installed on this host.',
        ),
      signal,
    );
    if (probeOut.code !== 0) {
      throw new UserError(
        'X_VIDEO_TRANSCODE_FAILED',
        'Could not inspect the downloaded X video.',
      );
    }

    let parsed: { format?: ProbeFormat; streams?: ProbeStream[] };
    try {
      const raw: unknown = JSON.parse(probeOut.stdout);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('INVALID_PROBE');
      }
      parsed = raw as { format?: ProbeFormat; streams?: ProbeStream[] };
    } catch {
      throw new UserError(
        'X_VIDEO_TRANSCODE_FAILED',
        'Could not inspect the downloaded X video.',
      );
    }

    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    if (!videoStream) {
      throw new UserError(
        'X_VIDEO_NO_MEDIA',
        'This X post does not contain a downloadable video.',
      );
    }
    const audioStream = streams.find((s) => s.codec_type === 'audio');
    const formatNames =
      typeof parsed.format?.format_name === 'string'
        ? parsed.format.format_name.toLowerCase().split(',')
        : [];
    const isMp4Container =
      formatNames.includes('mp4') || filePath.toLowerCase().endsWith('.mp4');
    const durationSeconds =
      parsePositiveNumber(parsed.format?.duration) ||
      parsePositiveNumber(videoStream.duration);

    return {
      durationSeconds,
      width: parsePositiveInt(videoStream.width),
      height: parsePositiveInt(videoStream.height),
      vcodec:
        typeof videoStream.codec_name === 'string'
          ? videoStream.codec_name.toLowerCase()
          : undefined,
      acodec:
        typeof audioStream?.codec_name === 'string'
          ? audioStream.codec_name.toLowerCase()
          : undefined,
      isMp4Container,
    };
  }

  async extract(
    canonicalUrl: string,
    statusId: string,
    options: XVideoExtractOptions,
    signal?: AbortSignal,
  ): Promise<XVideoResult> {
    const workDir = await mkdtemp(join(tmpdir(), 'graff-hq-xvid-'));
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
        'X_VIDEO_YTDLP_MISSING',
        'X video download requires yt-dlp installed on this host.',
      );
    const ffmpegMissing = (): UserError =>
      new UserError(
        'X_VIDEO_FFMPEG_MISSING',
        'X video download requires ffmpeg installed on this host.',
      );

    try {
      // Step 1: Probe metadata without downloading.
      const metaOut = await runSubprocess(
        this.ytDlpBin,
        [
          '--dump-single-json',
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
          'X_VIDEO_METADATA_FAILED',
          'Could not read X post metadata.',
        );
      }

      const rawEntries = Array.isArray(meta.entries)
        ? meta.entries
            .filter(
              (entry): entry is Record<string, unknown> =>
                !!entry && typeof entry === 'object' && !Array.isArray(entry),
            )
            .slice(0, MAX_X_VIDEOS_PER_POST)
        : null;

      if (rawEntries !== null) {
        if (rawEntries.length === 0) {
          throw new UserError(
            'X_VIDEO_NO_MEDIA',
            'This X post does not contain a downloadable video.',
          );
        }
        if (rawEntries.every((entry) => !hasVideoFormat(entry))) {
          throw new UserError(
            'X_VIDEO_NO_MEDIA',
            'This X post does not contain a downloadable video.',
          );
        }
      } else if (!hasVideoFormat(meta)) {
        throw new UserError(
          'X_VIDEO_NO_MEDIA',
          'This X post does not contain a downloadable video.',
        );
      }

      const entriesToCheck = rawEntries ?? [meta];
      if (
        meta.is_live === true ||
        meta.live_status === 'is_live' ||
        entriesToCheck.some(
          (entry) => entry.is_live === true || entry.live_status === 'is_live',
        )
      ) {
        throw new UserError(
          'X_VIDEO_LIVE_UNSUPPORTED',
          'Live broadcasts on X cannot be downloaded.',
        );
      }

      const totalMetadataDuration = entriesToCheck.reduce(
        (sum, entry) => sum + parsePositiveNumber(entry.duration),
        0,
      );
      if (totalMetadataDuration > options.maxMinutes * 60) {
        throw new UserError(
          'X_VIDEO_TOO_LONG',
          `This X video exceeds the ${options.maxMinutes}-minute maximum duration.`,
        );
      }

      const firstEntry = entriesToCheck[0] ?? meta;
      const safeTitle =
        sanitizeMetadataText(meta.title, 200) ||
        sanitizeMetadataText(firstEntry.title, 200) ||
        sanitizeMetadataText(meta.description, 200) ||
        `X video ${statusId}`;
      const author =
        sanitizeMetadataText(meta.uploader, 100) ||
        sanitizeMetadataText(meta.uploader_id, 100) ||
        sanitizeMetadataText(firstEntry.uploader, 100) ||
        sanitizeMetadataText(firstEntry.uploader_id, 100) ||
        sanitizeMetadataText(meta.channel, 100) ||
        'X';

      // Step 2: Download video(s) bounded by max-filesize and MAX_X_VIDEOS_PER_POST.
      const downloadOut = await runSubprocess(
        this.ytDlpBin,
        [
          '--no-warnings',
          '--format',
          'bestvideo[ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a]/best[ext=mp4]/best',
          '--merge-output-format',
          'mp4',
          '--max-filesize',
          `${options.maxDownloadMb}M`,
          '--playlist-items',
          `1-${MAX_X_VIDEOS_PER_POST}`,
          '--output',
          join(workDir, 'source_%(autonumber)02d.%(ext)s'),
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
      const sourceFiles = dirEntries
        .filter(
          (name) =>
            name.startsWith('source_') &&
            !name.endsWith('.part') &&
            !name.endsWith('.ytdl'),
        )
        .sort()
        .slice(0, MAX_X_VIDEOS_PER_POST);

      if (!sourceFiles.length) {
        if (
          /max-filesize/i.test(`${downloadOut.stdout}\n${downloadOut.stderr}`)
        ) {
          throw new UserError(
            'X_VIDEO_TOO_LARGE',
            `Source video exceeds the ${options.maxDownloadMb} MB download limit.`,
          );
        }
        throw new UserError(
          'X_VIDEO_DOWNLOAD_FAILED',
          'Could not download video from X.',
        );
      }

      // Step 3: Remux or transcode/segment each downloaded source into <= 48 MB Telegram MP4 parts.
      const preparedFiles: {
        filePath: string;
        sizeBytes: number;
        durationSeconds: number;
        width?: number;
        height?: number;
      }[] = [];

      for (const [sourceIndex, sourceName] of sourceFiles.entries()) {
        const sourcePath = join(workDir, sourceName);
        const sourceStat = await stat(sourcePath);
        const probe = await this.probeMedia(
          sourcePath,
          workDir,
          remainingMs(),
          signal,
        );

        const canFastRemux =
          probe.isMp4Container &&
          probe.vcodec === 'h264' &&
          (!probe.acodec || probe.acodec === 'aac') &&
          sourceStat.size <= MAX_TELEGRAM_VIDEO_BYTES;

        let producedForSource: string[] = [];

        if (canFastRemux) {
          const remuxPath = join(workDir, `remux_${sourceIndex}_000.mp4`);
          const remuxOut = await runSubprocess(
            this.ffmpegBin,
            [
              '-nostdin',
              '-hide_banner',
              '-loglevel',
              'error',
              '-i',
              sourcePath,
              '-c',
              'copy',
              '-movflags',
              '+faststart',
              remuxPath,
            ],
            workDir,
            remainingMs(),
            ffmpegMissing,
            signal,
          );
          if (remuxOut.code !== 0) {
            throw new UserError(
              'X_VIDEO_TRANSCODE_FAILED',
              'Could not remux X video to MP4.',
            );
          }
          const remuxStat = await stat(remuxPath);
          if (
            remuxStat.size > 0 &&
            remuxStat.size <= MAX_TELEGRAM_VIDEO_BYTES
          ) {
            producedForSource = [remuxPath];
          }
        }

        if (!producedForSource.length) {
          const prefix = `trans_${sourceIndex}_`;
          let needsSegment = false;
          let videoBitrateKbps = 1500;

          if (sourceStat.size > MAX_TELEGRAM_VIDEO_BYTES) {
            if (probe.durationSeconds > 0) {
              const targetVideoKbps =
                Math.floor(
                  (TARGET_VIDEO_SEGMENT_BYTES * 8) /
                    (probe.durationSeconds * 1000),
                ) - 128;
              if (targetVideoKbps >= 300) {
                videoBitrateKbps = Math.min(
                  2500,
                  Math.max(300, targetVideoKbps),
                );
              } else {
                needsSegment = true;
                videoBitrateKbps = 300;
              }
            } else {
              needsSegment = true;
              videoBitrateKbps = 800;
            }
          }

          if (!needsSegment) {
            const singleOutPath = join(workDir, `${prefix}000.mp4`);
            const ffmpegArgs = [
              '-nostdin',
              '-hide_banner',
              '-loglevel',
              'error',
              '-i',
              sourcePath,
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              '-pix_fmt',
              'yuv420p',
              '-vf',
              "scale='trunc(min(1280,iw)/2)*2':-2",
              ...(sourceStat.size > MAX_TELEGRAM_VIDEO_BYTES
                ? [
                    '-b:v',
                    `${videoBitrateKbps}k`,
                    '-maxrate',
                    `${videoBitrateKbps}k`,
                    '-bufsize',
                    `${videoBitrateKbps * 2}k`,
                  ]
                : []),
              '-c:a',
              'aac',
              '-b:a',
              '128k',
              '-movflags',
              '+faststart',
              singleOutPath,
            ];
            const transOut = await runSubprocess(
              this.ffmpegBin,
              ffmpegArgs,
              workDir,
              remainingMs(),
              ffmpegMissing,
              signal,
            );
            if (transOut.code !== 0) {
              throw new UserError(
                'X_VIDEO_TRANSCODE_FAILED',
                'Could not convert X video to MP4.',
              );
            }
            const outStat = await stat(singleOutPath);
            if (outStat.size > MAX_TELEGRAM_VIDEO_BYTES) {
              needsSegment = true;
              videoBitrateKbps = 300;
            } else {
              producedForSource = [singleOutPath];
            }
          }

          if (needsSegment) {
            const totalKbps = videoBitrateKbps + 128;
            const segmentSeconds = Math.max(
              60,
              Math.floor((TARGET_VIDEO_SEGMENT_BYTES * 8) / (totalKbps * 1000)),
            );
            const segPattern = join(workDir, `${prefix}seg_%03d.mp4`);
            const segOut = await runSubprocess(
              this.ffmpegBin,
              [
                '-nostdin',
                '-hide_banner',
                '-loglevel',
                'error',
                '-i',
                sourcePath,
                '-c:v',
                'libx264',
                '-preset',
                'veryfast',
                '-pix_fmt',
                'yuv420p',
                '-vf',
                "scale='trunc(min(1280,iw)/2)*2':-2",
                '-b:v',
                `${videoBitrateKbps}k`,
                '-maxrate',
                `${videoBitrateKbps}k`,
                '-bufsize',
                `${videoBitrateKbps * 2}k`,
                '-c:a',
                'aac',
                '-b:a',
                '128k',
                '-f',
                'segment',
                '-segment_time',
                String(segmentSeconds),
                '-segment_format',
                'mp4',
                '-segment_format_options',
                'movflags=+faststart',
                '-reset_timestamps',
                '1',
                segPattern,
              ],
              workDir,
              remainingMs(),
              ffmpegMissing,
              signal,
            );
            if (segOut.code !== 0) {
              throw new UserError(
                'X_VIDEO_TRANSCODE_FAILED',
                'Could not segment X video to MP4.',
              );
            }
            const segPrefix = `${prefix}seg_`;
            const segFiles = (await readdir(workDir))
              .filter(
                (name) => name.startsWith(segPrefix) && name.endsWith('.mp4'),
              )
              .sort()
              .map((name) => join(workDir, name));
            if (!segFiles.length) {
              throw new UserError(
                'X_VIDEO_TRANSCODE_FAILED',
                'Could not segment X video to MP4.',
              );
            }
            producedForSource = segFiles;
          }
        }

        for (const outPath of producedForSource) {
          const outStat = await stat(outPath);
          if (outStat.size <= 0) {
            throw new UserError(
              'X_VIDEO_TRANSCODE_FAILED',
              'Produced an empty MP4 video segment.',
            );
          }
          if (outStat.size > MAX_TELEGRAM_VIDEO_BYTES) {
            throw new UserError(
              'X_VIDEO_PART_TOO_LARGE',
              'A video part exceeded Telegram’s 50 MB upload size limit.',
            );
          }
          const outProbe = await this.probeMedia(
            outPath,
            workDir,
            remainingMs(),
            signal,
          );
          const partDuration = Math.max(
            1,
            Math.round(outProbe.durationSeconds || probe.durationSeconds || 1),
          );
          preparedFiles.push({
            filePath: outPath,
            sizeBytes: outStat.size,
            durationSeconds: partDuration,
            width: outProbe.width ?? probe.width,
            height: outProbe.height ?? probe.height,
          });
        }
      }

      if (!preparedFiles.length) {
        throw new UserError(
          'X_VIDEO_TRANSCODE_FAILED',
          'Could not produce any Telegram-ready MP4 video parts.',
        );
      }

      const totalParts = preparedFiles.length;
      const slug = slugifyTitle(safeTitle);
      const parts: XVideoPart[] = [];
      let totalDuration = 0;

      for (const [index, item] of preparedFiles.entries()) {
        const partNumber = index + 1;
        totalDuration += item.durationSeconds;
        const fileName =
          totalParts === 1
            ? `${slug}-${statusId}.mp4`
            : `${slug}-${statusId}-part${partNumber}of${totalParts}.mp4`;
        const caption =
          totalParts === 1
            ? `${safeTitle} (${formatDuration(item.durationSeconds)})`.slice(
                0,
                900,
              )
            : `Part ${partNumber}/${totalParts} — ${safeTitle}`.slice(0, 900);

        parts.push({
          filePath: item.filePath,
          fileName,
          partNumber,
          totalParts,
          durationSeconds: item.durationSeconds,
          ...(item.width !== undefined ? { width: item.width } : {}),
          ...(item.height !== undefined ? { height: item.height } : {}),
          sizeBytes: item.sizeBytes,
          caption,
        });
      }

      const durationSeconds =
        totalMetadataDuration > 0
          ? Math.round(totalMetadataDuration)
          : totalDuration;

      return {
        title: safeTitle,
        author,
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
