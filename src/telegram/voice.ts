import { Injectable } from '@nestjs/common';
import { Api } from 'grammy';
import OpenAI, { toFile } from 'openai';
import { AppConfig } from '../config/config.js';
import { Authorization } from '../auth/auth.js';
import { Database } from '../database/database.js';
import { AiBudget } from '../llm/budget.js';
import { UserError } from '../common/errors.js';
import type { RequestContext } from '../tasks/contracts.js';
import { opusDurationSeconds, parseVoiceMetadata } from './voice-format.js';
import { remuxOpusToWebm } from './voice-remux.js';

@Injectable()
export class VoiceGateway {
  constructor(private readonly config: AppConfig) {}

  async download(fileId: string): Promise<Buffer> {
    const token = this.config.values.TELEGRAM_BOT_TOKEN;
    const file = await new Api(token, { timeoutSeconds: 15 }).getFile(fileId);
    const path = file.file_path;
    if (
      !path ||
      !/^[a-zA-Z0-9_/-]+\.(?:oga|ogg)$/.test(path) ||
      path.includes('..') ||
      path.startsWith('/')
    )
      throw new Error('VOICE_FILE_PATH_INVALID');
    if (file.file_size && file.file_size > this.config.values.VOICE_MAX_BYTES)
      throw new Error('VOICE_FILE_TOO_LARGE');
    const response = await fetch(
      `https://api.telegram.org/file/bot${token}/${path}`,
      {
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok || !response.body)
      throw new Error('VOICE_DOWNLOAD_FAILED');
    const max = this.config.values.VOICE_MAX_BYTES;
    const declared = Number(response.headers.get('content-length') ?? 0);
    if (declared > max) throw new Error('VOICE_FILE_TOO_LARGE');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > max) throw new Error('VOICE_FILE_TOO_LARGE');
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    return Buffer.concat(chunks);
  }

  remux(audio: Buffer): Promise<Buffer> {
    // WebM overhead may increase the container size, while staying under the
    // transcription API's upload limit even for the maximum input setting.
    return remuxOpusToWebm(
      audio,
      Math.min(this.config.values.VOICE_MAX_BYTES * 2 + 65536, 24000000),
    );
  }

  async transcribe(audio: Buffer): Promise<string> {
    const client = new OpenAI({
      apiKey: this.config.values.OPENAI_API_KEY,
      timeout: this.config.values.LLM_TIMEOUT_MS,
      maxRetries: 0,
    });
    const result = await client.audio.transcriptions.create({
      file: await toFile(audio, 'voice.webm', { type: 'audio/webm' }),
      model: this.config.values.VOICE_MODEL,
      response_format: 'json',
    });
    return result.text;
  }
}

@Injectable()
export class VoiceService {
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly budget: AiBudget,
    private readonly gateway: VoiceGateway,
  ) {}

  async transcribe(ctx: RequestContext, metadata: string): Promise<string> {
    const v = this.config.values;
    if (!v.VOICE_ENABLED || !v.OPENAI_API_KEY || !v.TELEGRAM_BOT_TOKEN)
      throw new UserError(
        'VOICE_DISABLED',
        'Voice transcription is not configured. Please send a text message.',
      );
    const voice = parseVoiceMetadata(metadata);
    if (
      !voice ||
      voice.duration > v.VOICE_MAX_SECONDS ||
      voice.size > v.VOICE_MAX_BYTES
    )
      throw new UserError(
        'VOICE_LIMIT',
        `Please send a voice message up to ${v.VOICE_MAX_SECONDS} seconds.`,
      );
    await this.auth.requireOwner(this.db, ctx.ownerId);
    let audio: Buffer;
    try {
      audio = await this.gateway.download(voice.fileId);
    } catch {
      // Telegram download URLs contain the bot token; never propagate provider errors.
      throw new UserError(
        'VOICE_DOWNLOAD',
        'Could not download this voice message. Please try again.',
      );
    }
    const seconds = opusDurationSeconds(audio, v.VOICE_MAX_SECONDS);
    const webm = await this.gateway.remux(audio);
    await this.auth.requireOwner(this.db, ctx.ownerId);
    // Reserve the full measured duration plus a second of rounding, at the
    // configured conservative rate, in the shared monthly budget.
    const amount = (Math.ceil(seconds + 1) / 60) * v.VOICE_USD_PER_MINUTE;
    const reservation = await this.budget.reserveAmount(
      `${ctx.requestId}:voice`,
      amount,
      'openai',
      v.VOICE_MODEL,
    );
    let transcript: string;
    try {
      transcript = (await this.gateway.transcribe(webm)).trim();
      await this.budget.finishAmount(reservation, true);
    } catch {
      await this.budget.finishAmount(reservation, false);
      throw new UserError(
        'VOICE_TRANSCRIPTION',
        'Could not transcribe this voice message. Please try again or send text.',
      );
    }
    if (!transcript || transcript.length > 4096)
      throw new UserError(
        'VOICE_TRANSCRIPT_INVALID',
        'The voice transcript was empty or too long. Please send a shorter message.',
      );
    return transcript;
  }
}
