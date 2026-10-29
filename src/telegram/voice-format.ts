import { UserError } from '../common/errors.js';

export const VOICE_PREFIX = '\u0001voice:';
export const VOICE_REJECTED = '\u0001voice-rejected';

export function voiceMetadata(
  fileId: string,
  duration: number,
  size: number | undefined,
): string {
  if (
    !/^[a-zA-Z0-9_-]{1,512}$/.test(fileId) ||
    !Number.isSafeInteger(duration) ||
    duration < 1 ||
    duration > 300 ||
    (size !== undefined &&
      (!Number.isSafeInteger(size) || size < 1 || size > 10000000))
  )
    return VOICE_REJECTED;
  return `${VOICE_PREFIX}${fileId}:${duration}:${size ?? 0}`;
}

export function parseVoiceMetadata(
  text: string,
): { fileId: string; duration: number; size: number } | null {
  if (!text.startsWith(VOICE_PREFIX)) return null;
  const match = /^([a-zA-Z0-9_-]{1,512}):([1-9]\d{0,2}):(0|[1-9]\d{0,7})$/.exec(
    text.slice(VOICE_PREFIX.length),
  );
  if (!match) return null;
  const duration = Number(match[2]);
  const size = Number(match[3]);
  return duration <= 300 && size <= 10000000
    ? { fileId: match[1]!, duration, size }
    : null;
}

/** Sum packet frame durations rather than trusting a Telegram duration or Ogg granule. */
export function opusDurationSeconds(data: Buffer, maxSeconds: number): number {
  const fail = (): never => {
    throw new UserError(
      'VOICE_INVALID',
      'The voice message is invalid or too long. Please send a shorter voice message.',
    );
  };
  let at = 0,
    stream: number | undefined,
    packetCount = 0,
    units = 0,
    ended = false;
  let parts: Buffer[] = [];
  let continues = false;
  while (at < data.length) {
    if (
      data.length - at < 27 ||
      data.toString('ascii', at, at + 4) !== 'OggS' ||
      data[at + 4] !== 0
    )
      return fail();
    const flags = data[at + 5]!;
    if (ended || Boolean(flags & 1) !== continues) return fail();
    const serial = data.readUInt32LE(at + 14);
    if (stream === undefined) stream = serial;
    else if (serial !== stream) return fail();
    const count = data[at + 26]!;
    const headerEnd = at + 27 + count;
    if (headerEnd > data.length) return fail();
    let body = headerEnd;
    for (let i = 0; i < count; i++) {
      const length = data[at + 27 + i]!;
      if (body + length > data.length) return fail();
      parts.push(data.subarray(body, body + length));
      body += length;
      continues = length === 255;
      if (continues) continue;
      const packet = Buffer.concat(parts);
      parts = [];
      if (packetCount === 0) {
        if (packet.length < 19 || packet.toString('ascii', 0, 8) !== 'OpusHead')
          return fail();
      } else if (packetCount === 1) {
        if (packet.length < 8 || packet.toString('ascii', 0, 8) !== 'OpusTags')
          return fail();
      } else {
        if (!packet.length) return fail();
        const toc = packet[0]!;
        const config = toc >> 3;
        // Frame duration in 2.5ms units, per RFC 6716 section 3.1.
        const frame =
          config >= 16
            ? 1 << (config & 3)
            : config >= 12
              ? 4 << (config & 1)
              : (config & 3) === 3
                ? 24
                : 4 << (config & 3);
        const code = toc & 3;
        const frames =
          code === 0
            ? 1
            : code < 3
              ? 2
              : packet.length > 1
                ? packet[1]! & 63
                : 0;
        if (!frames || frame * frames > 48) return fail();
        units += frame * frames;
        if (units > maxSeconds * 400) return fail();
      }
      packetCount++;
    }
    if ((flags & 4) !== 0) ended = true;
    at = body;
  }
  if (!ended || continues || packetCount < 3 || units <= 0) return fail();
  return units / 400;
}
