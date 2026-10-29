# Voice messages

Send a private Telegram voice message to GRAFF HQ to use the same task, reminder, note and work commands as text. The bot transcribes the voice message with OpenAI and processes the resulting text as one request. Speech recognition can mishear names or dates; check the bot's response. Compound task-and-note extraction is not yet implemented.

Voice requires `OPENAI_API_KEY`, even if another provider handles text, and **ffmpeg** installed and available on the laptop's PATH. Check with `ffmpeg -version`; on an Arch-based system, install the `ffmpeg` package if it is missing. Voice is enabled by default when that key and the Telegram bot token are configured. Optional settings in `.env`:

```dotenv
VOICE_ENABLED=true
VOICE_MODEL=gpt-transcribe
VOICE_MAX_SECONDS=120
VOICE_MAX_BYTES=5000000
VOICE_USD_PER_MINUTE=0.006
```

Set `VOICE_ENABLED=false` to disable transcription. The default configured rate is a conservative estimate for `gpt-transcribe` at the time this feature was built; verify the provider's current price and adjust the rate if pricing or the model changes. Voice transcription uses the same application-level monthly AI budget as text. Reservations are retained conservatively when a request's outcome is uncertain. This application budget is not a guaranteed provider invoice cap.

The first implementation accepts Telegram Ogg/Opus voice messages up to two minutes and five MB by default. It validates both file bytes and encoded audio duration before making a paid transcription request. The app uses ffmpeg to repackage the Opus audio into WebM in memory, without re-encoding, then sends WebM to OpenAI; it does not write audio files to disk. Repackaging has time and output size limits. If ffmpeg is missing or cannot process the recording, the bot reports an error before making a paid transcription call. Forwarded, unauthorized and rate-limited voice messages are not downloaded or transcribed. Until processing succeeds, the Telegram file identifier is stored in the same durable inbox as other requests; after success it is replaced by the transcript. Inbox content expires after seven days under the existing retention policy. The Telegram bot token and file URL must never be shared.

OpenAI receives the recording for transcription; its retention and account policies apply. No external provider has been called as part of automated testing. Real microphone input, transcription quality and API access must still be checked on the laptop after the user starts the new build. See [OpenAI's file transcription guide](https://developers.openai.com/api/docs/guides/speech-to-text) and [model pricing](https://developers.openai.com/api/docs/models/gpt-transcribe).
