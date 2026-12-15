import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { UserError } from '../common/errors.js';

export const CHANNEL_USERNAME_PATTERN = /^[a-z][a-z0-9_]{3,31}$/;

export interface MtprotoStoredSession {
  sessionString: string;
  apiId: number;
  connectedAt: string;
}

const storedSessionSchema = z.strictObject({
  sessionString: z.string().min(1),
  apiId: z.number().int().min(1).max(2147483647),
  connectedAt: z.string().min(1),
});

/**
 * Normalize a public Telegram channel reference (`username`, `@username`, or
 * `https://t.me/username`) to a lowercase username, or `null` if invalid.
 */
export function normalizeChannelUsername(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    /\s/.test(trimmed) ||
    [...trimmed].some((char) => {
      const code = char.codePointAt(0)!;
      return code < 32 || code === 127;
    })
  ) {
    return null;
  }
  let candidate = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return null;
    }
    if (
      url.protocol !== 'https:' ||
      url.hostname.toLowerCase() !== 't.me' ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    const match = /^\/([^/]+)$/.exec(url.pathname);
    if (!match) return null;
    candidate = match[1]!;
  } else if (trimmed.startsWith('@')) {
    candidate = trimmed.slice(1);
  }
  const normalized = candidate.toLowerCase();
  return CHANNEL_USERNAME_PATTERN.test(normalized) ? normalized : null;
}

export function validateMtprotoSessionPath(filePath: string): string {
  const trimmed = typeof filePath === 'string' ? filePath.trim() : '';
  if (
    !trimmed ||
    [...trimmed].some((char) => {
      const code = char.codePointAt(0)!;
      return code < 32 || code === 127;
    }) ||
    trimmed.split(/[\\/]/).includes('..')
  ) {
    throw new UserError(
      'MTPROTO_SESSION_PATH_INVALID',
      'MTProto session path is invalid.',
    );
  }
  return resolve(trimmed);
}

export function sealMtprotoSession(
  value: MtprotoStoredSession,
  key: string,
): string {
  if (!/^[a-f0-9]{64}$/i.test(key)) {
    throw new Error('MTPROTO_SESSION_KEY_INVALID');
  }
  const parsed = storedSessionSchema.parse(value);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(parsed), 'utf8'),
    cipher.final(),
  ]);
  return JSON.stringify({
    version: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  });
}

export function openMtprotoSession(
  raw: string,
  key: string,
): MtprotoStoredSession {
  try {
    if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error();
    const envelope: unknown = JSON.parse(raw);
    if (!envelope || typeof envelope !== 'object') throw new Error();
    const fields = envelope as Record<string, unknown>;
    if (
      fields.version !== 1 ||
      typeof fields.iv !== 'string' ||
      typeof fields.tag !== 'string' ||
      typeof fields.ciphertext !== 'string'
    ) {
      throw new Error();
    }
    const iv = Buffer.from(fields.iv, 'base64');
    const tag = Buffer.from(fields.tag, 'base64');
    if (iv.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(key, 'hex'),
      iv,
    );
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(fields.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    return storedSessionSchema.parse(JSON.parse(plaintext));
  } catch {
    throw new Error('MTPROTO_SESSION_DECRYPT_FAILED');
  }
}

export async function readEncryptedMtprotoSession(
  filePath: string,
  key: string,
): Promise<MtprotoStoredSession> {
  const resolvedPath = validateMtprotoSessionPath(filePath);
  let info;
  try {
    info = await lstat(resolvedPath);
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === 'ENOENT') {
      throw new UserError(
        'MTPROTO_SESSION_MISSING',
        'MTProto session file was not found. Run pnpm tg:connect locally first.',
      );
    }
    throw error;
  }
  if (info.isSymbolicLink()) {
    throw new UserError(
      'MTPROTO_SESSION_SYMLINK_REJECTED',
      'MTProto session path must not be a symbolic link.',
    );
  }
  if (!info.isFile()) {
    throw new UserError(
      'MTPROTO_SESSION_NOT_REGULAR_FILE',
      'MTProto session path must be a regular file.',
    );
  }
  if (info.size > 65536) {
    throw new UserError(
      'MTPROTO_SESSION_TOO_LARGE',
      'MTProto session file exceeds the maximum allowed size.',
    );
  }
  const raw = await readFile(resolvedPath, 'utf8');
  return openMtprotoSession(raw, key);
}
