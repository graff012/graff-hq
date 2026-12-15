# Telegram channel ingestion via MTProto (`teleproto`)

GRAFF HQ supports two ways to ingest public Telegram channel posts into private research (`ResearchItem` with `origin = 'TELEGRAM_CHANNEL'`):

1. Explicit manual forwarding of public channel posts to the bot (zero user-account session required; see [RESEARCH.md](RESEARCH.md)).
2. Opt-in read-only MTProto polling of an explicit owner-configured channel allowlist via `teleproto@1.237.0`.

## Chosen client & rationale

- **Client:** `teleproto@1.237.0` (pinned in `package.json` and `pnpm-lock.yaml`), the maintained TypeScript ESM fork recommended by the archived GramJS maintainers.
- **Why `teleproto` over TDLib:** Pure Node/ESM dependency with typed TL schema (`Api.contacts.ResolveUsername`, `Api.messages.GetHistory`) and `StringSession`, avoiding native C++ `tdjson` toolchain builds in Alpine Docker images while keeping session material encrypted at rest by GRAFF HQ (`AES-256-GCM`).

## Interactive local setup (`pnpm tg:connect`)

Never trigger MTProto sign-in in the background or send phone numbers, login codes, 2FA passwords, or session strings through Telegram chat.

1. Obtain an API ID and API hash at [https://core.telegram.org/api/obtaining_api_id](https://core.telegram.org/api/obtaining_api_id) and set `MTPROTO_API_ID` and `MTPROTO_API_HASH` in `.env`.
2. Build and run the interactive local setup script on your host terminal:
   ```sh
   pnpm build
   pnpm tg:connect
   ```
3. Enter your phone number, Telegram login code, and optional 2FA password locally. The script:
   - uses a silent `teleproto` logger and never prints secrets or session strings;
   - generates a 64-character hex `MTPROTO_SESSION_KEY` in `.env` (`0600`) if not already present;
   - encrypts `{ sessionString, apiId, connectedAt }` with AES-256-GCM (random 12-byte IV, `version: 1`) and writes `MTPROTO_SESSION_PATH` (`data/credentials/mtproto.json`, `0600` in a `0700` directory).
4. Configure your explicit channel allowlist and enable ingestion in `.env`:
   ```env
   MTPROTO_ENABLED=true
   MTPROTO_CHANNELS=["example_channel"]
   ```
5. Apply Migration #13 (`pnpm db:deploy`) and restart GRAFF HQ. Use `/channels` for status and `/channels sync` for on-demand syncing.

## Enforced security & reliability invariants

- **Strict work-owner boundary:** `MtprotoChannelService` requires `auth.requireOwner(...)` and `owner.telegramId === config.workOwnerTelegramId` before reads, status checks, syncs, and outbox delivery (`Outbox.deliverOne` rechecks `MTPROTO_ENABLED` and `workOwnerTelegramId`).
- **Encrypted session storage:** `readEncryptedMtprotoSession` rejects empty paths, control characters, `..` path segments, symlinks (`lstat().isSymbolicLink()`), non-regular files, and oversized files before decrypting with `MTPROTO_SESSION_KEY`.
- **Read-only, non-streaming client:** `TeleprotoChannelClient` sets `catchUp: false`, `autoReconnect: false`, `connectionRetries: 1`, `floodSleepThreshold: 0`, and a silent logger, never attaches update handlers, and only invokes `contacts.ResolveUsername` and `messages.GetHistory`, disconnecting in `finally`.
- **Allowlist & channel identity verification:** `verifyResolvedPublicChannel` verifies the resolved entity is a public broadcast `Channel` (`broadcast === true`, not a user, private chat, basic chat, or megagroup), matches the lowercase allowlisted username, and matches any stored `channelId` before reading history.
- **Cursor atomicity & burst safety:** History reads execute completely outside database transactions. On `minMessageId > 0`, `GetHistory` paginates backwards (bounded up to 5 pages) and commits the oldest unseen posts first in ascending `messageId` order inside a short `db.$transaction` with `ResearchService.addForwarded`. `MtprotoChannelCursor.lastMessageId` advances only when that transaction commits.
- **Flood-wait cooldown & untrusted data:** `FloodWaitError` / `FLOOD_WAIT_<n>` responses persist `nextAllowedAt` (clamped up to 24h) and `lastError = 'FLOOD_WAIT'` without advancing `lastMessageId`; subsequent syncs skip cooling-down channels without contacting Telegram. Ingested posts stay labeled `TELEGRAM_CHANNEL` (`[untrusted forward]`) and are excluded from AI `/ask` and `/digest research` prompts.

## Verification boundary

Unit and embedded PostgreSQL tests validate encryption, symlink/traversal rejection, channel verification, burst pagination/cursor atomicity, flood-wait cooldowns, owner isolation, and `/channels` commands with mocked `MtprotoChannelClient` implementations. Live MTProto account authorization and live Telegram channel fetches require owner credentials on the host.
