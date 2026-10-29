import { spawn } from 'node:child_process';
import { UserError } from '../common/errors.js';

/** Repackage validated Opus into WebM without re-encoding, network or disk. */
export function remuxOpusToWebm(
  audio: Buffer,
  maxBytes: number,
  // Overridable only for tests; production uses the installed ffmpeg binary.
  executable = 'ffmpeg',
  timeoutMs = 15000,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let size = 0;
    const chunks: Buffer[] = [];
    const child = spawn(
      executable,
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-protocol_whitelist',
        'pipe',
        '-f',
        'ogg',
        '-i',
        'pipe:0',
        '-map',
        '0:a:0',
        '-c:a',
        'copy',
        '-f',
        'webm',
        'pipe:1',
      ],
      {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
        env: { PATH: process.env.PATH, LANG: 'C' },
      },
    );
    const finish = (error?: UserError): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        child.kill('SIGKILL');
        reject(error);
      } else {
        resolve(Buffer.concat(chunks));
      }
    };
    const failed = (): UserError =>
      new UserError(
        'VOICE_CONVERSION',
        'Could not prepare this voice message. Please try again or send text.',
      );
    const timer = setTimeout(() => finish(failed()), timeoutMs);
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish(
        error.code === 'ENOENT'
          ? new UserError(
              'VOICE_FFMPEG_MISSING',
              'Voice messages need ffmpeg installed on this laptop. Please send text or install ffmpeg.',
            )
          : failed(),
      );
    });
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) return finish(failed());
      chunks.push(chunk);
    });
    child.stdout.on('error', () => finish(failed()));
    child.stdin.on('error', () => finish(failed()));
    child.on('close', (code) => {
      if (
        code !== 0 ||
        size < 4 ||
        !Buffer.concat(chunks, size)
          .subarray(0, 4)
          .equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
      )
        return finish(failed());
      finish();
    });
    child.stdin.end(audio);
  });
}
