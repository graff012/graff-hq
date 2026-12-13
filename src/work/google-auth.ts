import {
  randomBytes,
  createHash,
  timingSafeEqual,
  createCipheriv,
  createDecipheriv,
} from 'node:crypto';

export const GOOGLE_SCOPES = {
  gmail: 'https://www.googleapis.com/auth/gmail.metadata',
  gmailRead: 'https://www.googleapis.com/auth/gmail.readonly',
  calendar: 'https://www.googleapis.com/auth/calendar.events.readonly',
};

export function googleAuthorization(
  clientId: string,
  redirectUri: string,
): { url: string; state: string; verifier: string } {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: Object.values(GOOGLE_SCOPES).join(' '),
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent',
  }).toString();
  return { url: url.toString(), state, verifier };
}

export function googleStateMatches(
  expected: string,
  received: string | null,
): boolean {
  if (!received || received.length !== expected.length) return false;
  const left = Buffer.from(expected),
    right = Buffer.from(received);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function sealGoogleCredentials(value: unknown, key: string): string {
  if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error('GOOGLE_TOKEN_KEY_INVALID');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(value), 'utf8'),
    cipher.final(),
  ]);
  return JSON.stringify({
    version: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  });
}

export function openGoogleCredentials(value: string, key: string): unknown {
  try {
    if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error();
    const envelope: unknown = JSON.parse(value);
    if (!envelope || typeof envelope !== 'object') throw new Error();
    const fields = envelope as Record<string, unknown>;
    if (
      fields.version !== 1 ||
      typeof fields.iv !== 'string' ||
      typeof fields.tag !== 'string' ||
      typeof fields.ciphertext !== 'string'
    )
      throw new Error();
    const iv = Buffer.from(fields.iv, 'base64'),
      tag = Buffer.from(fields.tag, 'base64');
    if (iv.length !== 12 || tag.length !== 16) throw new Error();
    const cipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
    cipher.setAuthTag(tag);
    return JSON.parse(
      Buffer.concat([
        cipher.update(Buffer.from(fields.ciphertext, 'base64')),
        cipher.final(),
      ]).toString('utf8'),
    ) as unknown;
  } catch {
    throw new Error('GOOGLE_CREDENTIAL_DECRYPT_FAILED');
  }
}
