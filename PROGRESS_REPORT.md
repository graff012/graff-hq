# GRAFF HQ progress report

## X (Twitter) Video Download — 2026-12-29

- Added additive Migration #15 (`20261229000100_x_video`) introducing `XVideoJob` with foreign key to `User`, owner-scoped and lease indexes, unique `sourceKey` idempotency, and SQL `CHECK` constraints on `statusId`, `canonicalUrl`, and job counters.
- Added Zod-validated `X_VIDEO_ENABLED`, `X_VIDEO_MAX_MINUTES`, `X_VIDEO_MAX_DOWNLOAD_MB`, `X_VIDEO_TIMEOUT_MS`, and `X_VIDEO_COOKIES_PATH` (with traversal/control rejection) to `src/config/config.ts` and `.env.example`.
- Implemented strict HTTPS X/Twitter URL parsing (`src/media/x-video-url.ts`), bounded subprocess `LocalXVideoRunner` (`src/media/x-video-runner.ts` using `yt-dlp`, `ffprobe`, and `ffmpeg` fast-remux or transcode/segment into `<= 48 MB` MP4 parts for up to 4 videos per post), and durable lease-renewed `XVideoService` (`src/media/x-video.ts`, exported from `MediaModule`).
- Wired `/xvideo <url>`, `/xvideo status`, and zero-AI-cost bare X URL routing into `Dispatcher` and background `sendVideo` delivery into `TelegramRuntime` (rechecking owner authorization before extraction and before every video part upload).
- Added `test/x-video.spec.ts` and `test/x-video.embedded.ts`, and updated `web/index.html`, `test/site.spec.ts`, `PROJECT_STATUS.md`, and `PROGRESS_REPORT.md`.

## Live Hourly Personal Command Center Dashboard — 2026-12-16

- Added additive Migration #14 (`20261216000100_dashboard_snapshot`) introducing `DashboardSnapshot` with foreign key to `User`, unique `(ownerId, kind, periodKey)`, `(ownerId, kind, createdAt)` index, and `DashboardSnapshot_kind_check` (`'HOURLY' | 'DAILY_ARTICLES'`).
- Added Zod-validated `DASHBOARD_ENABLED`, `DASHBOARD_REFRESH_MINUTES`, `DASHBOARD_X_INTERVAL_HOURS`, `DASHBOARD_TOKEN`, and `TODO_REMINDER_ENABLED` to `src/config/config.ts` and `.env.example`, and added `DASHBOARD_TOKEN` secret scrubbing in `orchestrator.ts`, `knowledge.ts`, `work.ts`, and `dashboard.ts`.
- Implemented deterministic SWE job scoring and Telegram channel post classification (`src/dashboard/swe-scorer.ts`), `DashboardService` (`src/dashboard/dashboard.ts`) with out-of-transaction external sync, DB-only fallback, live task/reminder/idea/budget overlay, once-daily Tech & Life reading curation, and idempotent morning/evening Telegram todo reminders (`runTodoReminder`, `Outbox` delivery-time checks), plus `TelegramRuntime` hourly scheduling (`dashboard_hourly`).
- Added `DashboardController` (`GET /api/dashboard`, rate-limited `POST /api/dashboard/refresh`) protected by `isAuthorizedDashboardRequest` (timing-safe Bearer/query token or loopback-only without `x-forwarded-for`), moved the reference page to `GET /docs`, and added the clean, self-contained live dashboard at `GET /` (`web/dashboard.html`).
- Added `test/dashboard.spec.ts` and `test/dashboard.embedded.ts`, and updated `test/site.spec.ts`, `web/index.html`, `PROJECT_STATUS.md`, and `PROGRESS_REPORT.md`.

## MTProto groups, read-only DMs, and human-confirmed DM sending — 2026-12-16

- Extended `src/config/config.ts` and `.env.example` with opt-in `MTPROTO_ALLOW_GROUPS`, `MTPROTO_DM_READ_ENABLED`, `MTPROTO_DM_SEND_ENABLED`, and `MTPROTO_SEND_ALLOWLIST` (all defaulting to safe `false`/`[]`), allowing `MTPROTO_CHANNELS` to be empty when DM read or send is enabled.
- Extended `src/research/mtproto-client.ts` (`verifyResolvedPublicChannel(..., allowGroups)` and `TeleprotoChannelClient`) with `listUnreadDialogs`, `readConversation` (read-only `GetHistory` without `ReadHistory`, scoped to existing recent dialogs), and `sendDirectMessage` (restricted strictly to existing non-bot, non-self 1-on-1 `Api.User` dialogs, never cold-messaging or blasting groups).
- Added `MtprotoMessagingService` (`src/research/mtproto-messaging.ts`, exported from `MtprotoModule`), inline `[✉️ Confirm send]` / `[❌ Cancel]` buttons (`src/telegram/buttons.ts`), `Dispatcher` wiring for `/tg unread`, `/tg read <peer> [limit]`, `/tgsend <peer> <message>`, and `/confirmsend <uuid>` outside DB transactions, and `Outbox` delivery-time rechecks.
- Enforced at-most-once sending by locking and consuming `PendingAction` (`mtproto-send-v1`, 10-minute TTL) inside PostgreSQL _before_ invoking `sendDirectMessage`, with `MTPROTO_SEND_ALLOWLIST`, 5s / 20-per-hour per-owner rate limits, and `FLOOD_WAIT` mapping.
- Updated `docs/MT_PROTO_PLAN.md`, `web/index.html`, `PROJECT_STATUS.md`, `test/buttons.spec.ts`, `test/site.spec.ts`, `test/mtproto.spec.ts`, and `test/mtproto.embedded.ts` (mocked `MtprotoChannelClient`; live Telegram account calls were not executed in this session).

## MTProto allowlisted public channel ingestion — 2026-12-15

- Added additive Migration #13 (`20261215000100_mtproto_channels`) introducing `MtprotoChannelCursor` with foreign key to `User`, unique `(ownerId, username)`, `(ownerId, lastSyncedAt)` index, and explicit SQL `CHECK` constraints on `username` and `lastMessageId`.
- Added 9 Zod-validated `MTPROTO_*` configuration variables (`src/config/config.ts`, `.env.example`) and secret scrubbing for `MTPROTO_API_HASH` and `MTPROTO_SESSION_KEY` (`src/orchestrator/orchestrator.ts`, `src/knowledge/knowledge.ts`, `src/work/work.ts`).
- Implemented AES-256-GCM encrypted MTProto session storage and channel username normalization (`src/research/mtproto-auth.ts`), read-only `teleproto@1.237.0` client adapter with public broadcast verification and bounded `messages.GetHistory` pagination (`src/research/mtproto-client.ts`), and `MtprotoChannelService` (`src/research/mtproto-channels.ts`, `MtprotoModule`) with strict work-owner isolation, out-of-transaction fetching, atomic cursor updates, flood-wait cooldown persistence, and outbox delivery rechecks.
- Added interactive local login helper `scripts/connect-telegram.js` (`pnpm tg:connect`), `/channels` and `/channels sync` Telegram commands (`Dispatcher`), scheduled background sync loop (`TelegramRuntime`), and updated [MT_PROTO_PLAN.md](docs/MT_PROTO_PLAN.md), [web/index.html](web/index.html), and [PROJECT_STATUS.md](PROJECT_STATUS.md).
- Live MTProto user-account authorization (`pnpm tg:connect`) and live channel reads were not executed in this session (require owner credentials on host); unit and embedded PostgreSQL tests use mocked `MtprotoChannelClient` implementations.

## YouTube podcast audio extraction — 2026-12-14

- Added additive Migration #12 (`20261214000200_youtube_audio`) introducing `YoutubeAudioJob` with owner-scoped indexes, unique `sourceKey` idempotency, and SQL `CHECK` constraints on `videoId`, `canonicalUrl`, and job counters.
- Added `YOUTUBE_AUDIO_*` configuration (`src/config/config.ts`, `.env.example`) and `MediaModule` (`src/media/`) with strict HTTPS YouTube URL validation, bare-link auto-detection, and `LocalYoutubeAudioRunner` (`yt-dlp` + `ffmpeg` mono MP3 segmentation <=45 MB per part for 4–5 hour podcasts).
- Wired `/ytaudio <url>`, `/ytaudio status`, and zero-AI-cost bare YouTube URL routing into `Dispatcher` and background lease-renewed audio upload into `TelegramRuntime` (dedicated 300s upload client).

## Task/note CRUD, operator alerts, unified search & inline buttons — 2026-12-14

Completed four high-impact usability and observability increments using the 4-stage pipeline:

1. **Complete Task & Note Editing + Safe Deletion (`14c168a`):** Added `/editdue`, `/editnote`, `/appendnote`, and 24-hour confirmed deletion (`/deletetask`, `/deletenote`, `/confirmdelete`) reusing `PendingAction` (`DeleteConfirmService`, `SAVEPOINT` atomicity), plus `editTaskDue`, `appendNote`, and `proposeDelete` Zod tools.
2. **`/budget` Status & Proactive Operator Alerts (`3e5baf7`):** Added `AiBudget.summary()`, `OperatorAlertService` (`OpsModule`), `/budget` command + `getBudgetStatus` tool (work-owner gated), and periodic deduplicated Telegram alerts (`OPERATOR_ALERTS_ENABLED=true`) for 80%/100% monthly AI budget, Google OAuth 7-day testing token age (>= 5.5 days), and terminal failed reminders, with delivery-time `Outbox` rechecks.
3. **Unified PostgreSQL Knowledge Search & Grounded `/ask` (`8cec8ee`):** Added `KnowledgeService` (`KnowledgeModule`), `/search <query>` + `searchKnowledge` across owner-scoped `Task`, `Note`, `ResearchItem`, and `TrackedJob`, and out-of-transaction citation-grounded `/ask <question>` + `askKnowledge` (excluding `TELEGRAM_CHANNEL` forwards from AI input, validating `T#`/`N#`/`R#`/`J#` citations, reconciling budget, with deterministic fallback).
4. **Telegram Inline Buttons & `callback_query` Support (`f18ad04`):** Added additive 11th migration `20261214000100_inline_buttons` (`OutboundMessage.buttons`), strict allowlist `callbackDataToCommand` (`src/telegram/buttons.ts`), durable private-chat `callback_query` ingestion + `answerCallbackQuery`, one-tap buttons for `/plan`, `/deletetask`/`/deletenote`, `/tasks` completion/pagination, reminder snooze (`/snoozereminder`, `1h` / `Tomorrow 09:00`), and `/hhalerts` digest saving, plus 7-day retention cleanup of `buttons`.
5. **Final verification (all 4 features combined):** `pnpm db:validate`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check` passed; `pnpm db:deploy` applied all 11 migrations to `graffhq`; `pnpm test` (**20 suites, 181 tests**); `pnpm test:embedded` (**25 suites, 128 tests**); `node scripts/verify-native.js` (**3 suites, 41 tests**).

## Task reopen & title edit — 2026-12-13

1. Added owner-scoped `TaskService.reopen()` and `TaskService.editTitle()` with strict 32-bit ID and `safeText` (`1–300` char) validation, preserving task status and deadlines.
2. Added `/reopen <number>` and `/edittask <number> <new title>` Telegram commands and `reopenTask` / `editTask` strict Zod tools (17 typed tools total), enforcing owner-text number reference (`REFERENCE_REQUIRED`) and exact title preservation (`TASK_CONTENT_CHANGED`) in `Orchestrator`.
3. Verification results: `pnpm typecheck`, `pnpm lint`, `pnpm format:check` passed; `pnpm test` (**19 suites, 171 tests**); `pnpm test:embedded` (**21 suites, 106 tests**, including `test/task-edit-reopen.embedded.ts`); `node scripts/verify-native.js` (**3 suites, 41 tests**).

## Packaging hygiene, HH alert hardening, and legacy API retirement — 2026-12-13

1. **Docker & repository hygiene:** Removed dev-only `pnpm exec prisma generate` from the `Dockerfile` runner stage (the Prisma 7 ESM client is compiled into `dist/` in the builder stage), mounted `./data/credentials:/app/data/credentials:ro` in `docker-compose.yml`, excluded `data/credentials` in `.dockerignore`, and added `codex-session-*.md` to `.gitignore`.
2. **Closed HH public API retirement (non-destructive):** Removed `searchVacancies` from `src/tools/catalog.ts` (15 typed tools total), removed `CareerAlertScheduler` polling from `TelegramRuntime`, and updated `/jobs` and `/career alerts` to redirect users to `/hhalerts` and `@hh_rabota_bot` (while keeping `/career alerts off` and existing `CareerAlert`/`CareerAlertNotice` tables intact without a destructive migration).
3. **HH alert boundary & atomicity hardening:** Injected `Authorization` into `HhAlertService`, moved `addForwarded` onto the dispatcher's `Prisma.TransactionClient` (`tx`), enforced work-owner isolation on `/hhalerts status` and `/hhalerts scan`, wrapped `scan()` persistence and digest outbox queueing in one advisory-locked transaction, and added delivery-time `HH_ALERTS_ENABLED` / `workOwnerTelegramId` checks in `Outbox.deliverOne`. Added `test/hh-alerts.embedded.ts` covering all 10 SQL migrations on PGlite.
4. **Verification results (executed on host):**
   - `pnpm db:generate`, `pnpm db:validate`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`: **Passed** (0 errors).
   - `pnpm test`: **19 suites passed, 170 tests passed**.
   - `pnpm test:embedded`: **20 suites passed, 101 tests passed**.
   - `pnpm db:deploy`: **All 10 migrations applied** to `graffhq`.
   - `node scripts/verify-native.js`: **3 suites passed, 41 tests passed** against native Docker PostgreSQL 17 + Redis 7.4.
   - `pnpm db:drill`: **Passed** (10 migrations, 5 tasks, 1 user restored and verified).
   - `docker compose --profile app build`: **Passed** (`graff-hq-app` image built cleanly).
   - Live Telegram, OpenAI/DeepSeek, Google (`gmail.readonly` / HH Autosearch), Odoo, GitHub, and X/Grok credential checks remain unexecuted in this session.

## HeadHunter email alerts — 2026-10-31

HH closed its job-seeker API on 2025-12-15; public vacancy search returned 403 from April 2026, and `dev.hh.ru` now offers only employer applications. The previously added HH OAuth/apply/chat layer was removed as unusable.

Replacement: HH Autosearch email ingestion.

1. HH Autosearch finds vacancies and emails them (official, no API).
2. GRAFF HQ reads only HH alert emails through Gmail with the `gmail.readonly` scope.
3. Vacancy links and titles are parsed, deduplicated by HH vacancy ID, stored locally, and delivered as one Telegram digest per batch.
4. `/hhalerts` lists recent vacancies, `/hhfind` filters them, `/hhalerts scan` checks now, and `/hhalerts status` reports setup.
5. Forwarded `@hh_rabota_bot` messages are accepted as a manual live-search bridge; other bot forwards are rejected.
6. No HH password, token, scraping, or browser automation is used. Applying remains manual or uses HH's own account features.

Verification: `pnpm typecheck`, lint and formatting passed; **19 unit suites, 170 tests**; **19 embedded suites, 97 tests**. Migration `20261031000200_hh_alerts` applied; **10 migrations** total. Live HH email ingestion was not executed because no HH Autosearch email or `gmail.readonly` consent exists yet; parsing, dedupe, Gmail querying and digest queueing were tested with fixtures.

## Native verification, containerization, compound plans and backup drill — 2026-10-29

Resumed from the saved Codex session and completed open roadmap items, native verification, packaging, and disaster recovery validation:

1. **Compound operations (plans):** Implemented atomic task-and-note creation (`/plan <task> | <note>` and `proposeTaskAndNote` tool). Prepares an explicit two-part proposal with 24-hour expiration that requires user confirmation via `/confirmplan <id>`. Both task and note commit within a single database transaction; neither commits if either fails.
2. **Vacancy tracking:** Implemented private owner-scoped job status management (`/jobsave`, `/joblist`, `/jobstatus`) across `saved`, `reviewed`, `ignored`, and `applied` states. All tracking is personal and internal, never mutating external systems.
3. **Application drafts:** Implemented `/draft` with factual experience anchoring, ensuring model selections remain strictly grounded in user-provided text.
4. **Native database & Redis verification:** Ran native verification against live Docker PostgreSQL 17 and Redis 7.4 via `node scripts/verify-native.js`. Applied all 8 migrations to both `graffhq` and `graffhq_test`. All native integration tests passed (**3 suites, 41 tests**), verifying concurrent advisory locks, real Redis delayed queue loss recovery, and transactional outbox idempotency.
5. **Native backup & restore drill:** Implemented and executed `scripts/backup-restore-drill.js` (`pnpm db:drill`) using native `pg_dump` and `pg_restore` in Docker. Verified that migrations, schema constraints, tasks, and user records restore cleanly in an isolated database without data corruption or owner permission issues.
6. **Containerized deployment:** Added a multi-stage Alpine `Dockerfile` with Node 24 LTS and FFmpeg, along with `docker compose` profiles (`app`, `full`) and `.dockerignore`.
7. **Verification results:**
   - Unit tests: **18 suites passed, 158 tests passed** (`pnpm test`).
   - Embedded database tests: **19 suites passed, 97 tests passed** (`pnpm test:embedded`).
   - Native integration tests: **3 suites passed, 41 tests passed** (`pnpm test:integration`).
   - Native backup drill: **Passed** (`pnpm db:drill`).
   - Lint and formatting: **Passed with 0 errors** (`pnpm lint`, `pnpm format:check`).

## Digests, career alerts and forwarded research — 2026-10-27

Added an on-demand research digest, opt-in daily job alerts, reviewable evidence-based application drafts, and direct forwarding of public Telegram channel text posts into private research. Forwarded excerpts are labeled untrusted, bypass command execution and are excluded from AI digest input. Scheduled work briefings now include up to three owner-scoped research links. No `.env` values or live user accounts were changed.

The combined checks passed: **157 unit tests in 18 suites, 93 embedded PostgreSQL tests in 17 suites**, build, schema validation, lint and formatting. Tests use mocked providers and embedded PostgreSQL. Apply the new career-alert and forwarded-research migrations before starting the updated bot. Native PostgreSQL/Redis, real provider access, Telegram delivery and backup restore are still separate host checks.

## Research and career increment — 2026-10-27

Added owner-scoped research references and natural-language/Telegram commands, opt-in on-demand X Search with provider citation filtering and durable cost accounting, plus read-only HeadHunter search, private preferences and explainable page-local matching. A generic HeadHunter search from the development environment returned HTTP 403. X Search is disabled until configured; no paid X request or account authorization was performed. See [research](docs/RESEARCH.md), [X Search](docs/X_SEARCH_ADAPTER.md) and [career search](docs/CAREER_SEARCH.md).

Improved inbox lease renewal, migration readiness checks and Obsidian export safety. The host must apply the pending research and career migrations. Combined checks passed: **141 unit tests in 15 suites, 79 embedded PostgreSQL tests in 13 suites**, plus build, schema validation, lint and formatting. Tests used mock API responses. Native PostgreSQL/Redis, live Telegram, X/Grok, HeadHunter permissions, and real-data model behavior remain unverified.

## Productivity and reliability increment — 2026-10-27

Implemented daily and weekly recurring reminders, bounded Telegram voice transcription via OpenAI, opt-in one-way Obsidian Markdown export, and a migration-history readiness check. Existing scheduled briefings remain off by default. Setup and limitations are described in [RECURRING_REMINDERS.md](docs/RECURRING_REMINDERS.md), [VOICE_INPUT.md](docs/VOICE_INPUT.md) and [OBSIDIAN_SETUP.md](docs/OBSIDIAN_SETUP.md).

The combined verification passed: **111 unit tests in 12 suites, 66 embedded PostgreSQL tests in nine suites**, plus build, typecheck, lint and formatting checks. Voice checks included a local in-memory ffmpeg remux. Provider calls were mocked; live transcription and Telegram delivery have not been verified. The additive `20261027000100_recurring_reminders` migration must be applied on the host. Real PostgreSQL/Redis tests, the selected Obsidian vault and device synchronization remain unverified in this sandbox.

Older entries below are historical snapshots; see [PROJECT_STATUS.md](PROJECT_STATUS.md) for the current rollout and remaining work.

## Work-source increment — 2026-10-26, version 0.3.0

Owner decisions: connect all requested work categories, keep the laptop pilot until the release is complete, and plan Obsidian use. Hosting and vault synchronization are deferred accordingly.

Implemented:

- Local Git metadata, selected GitHub issues/PRs, assigned Odoo project tasks/activities, unread Gmail headers and upcoming Calendar event metadata.
- Eleven validated tools and `/connections`, `/work [source]`, `/briefing [source]` commands. AI briefings use live/configured source snapshots plus owner-scoped saved tasks/reminders, validate references, and have no action tools.
- A designated work-owner boundary, including a delivery-time recheck for queued work responses. Other bot users cannot read global work accounts.
- IO time/size bounds, snapshot limits, caching, source-failure visibility, canonical links, configured-secret scrubbing and source timestamp labels.
- Google desktop OAuth setup with PKCE/state, callback host checking, encrypted refresh credentials and an auto-generated private encryption key. `pnpm google:connect` requires real client credentials and consent on the host.
- Read-only Git metadata enabled for the current GRAFF HQ repository as the initial allowlist entry. The actual local reader returned ready with one repository. Other work folders remain opt-in.
- No new database migration or added dependency. Existing v0.2 migrations still apply if pending. No external records were modified or messages sent during implementation checks.

Validation: unit and embedded PostgreSQL suites, compilation, lint and syntax checks passed during development. Final checks: **102 unit tests passed in ten suites, and 39 embedded PostgreSQL tests passed in four suites**. Build, lint, formatting and explicit type checking passed. The Google setup script also passed syntax checks. Provider calls were mocked; local Git reads were exercised against test repositories and GRAFF HQ. Account authentication, browser OAuth consent, actual Odoo/GitHub/Google permissions and real-model briefing quality remain **unverified** until setup. Native PostgreSQL/Redis and host deployment gates remain pending.

Required owner identifiers: Odoo base URL/database/version and user/assignee ID; GitHub owner/repository identifiers; additional local repository roots. API keys/client secrets stay in local configuration. Setup is documented in `docs/WORK_INTEGRATIONS.md`.

## Productivity increment — 2026-10-25–26, version 0.2.0 (historical)

The owner requested continued work toward the complete personal AI platform. The original Phase 0/1 reports below remain historical. Current capabilities, rollout commands and owner inputs are summarized in `PROJECT_STATUS.md`.

Implemented in this increment:

- Eight closed, typed tools across OpenAI/DeepSeek: create/list/complete tasks, create/search notes, create/list/cancel reminders.
- Task status/date/title filters, unique-title completion and refusal of ambiguous or invented identifiers.
- Explicit note capture with verbatim content preservation and owner-scoped retrieval.
- One-off reminders with a real embedded BullMQ 6.4.2 worker and ioredis 6.0.0. PostgreSQL rows persist scheduling intent; Redis is reconstructible. Due jobs create one transactional delivery record, and delivery/cancellation share consistent lock ordering.
- Conversational reminder clarification across separate date/time replies; weekdays, relative durations and am/pm input.
- Persistent transient reminder-send retries, terminal failure visibility, catch-up notifications and backup recovery for missing delivery projections.
- Additive migration `20261025000100_productivity`; existing task data is preserved.
- Native Redis queue-loss/delayed-delivery tests, CI Redis service and an updated host verifier.
- Privacy regression coverage for multiline provider errors; logs exclude original messages and payloads.

Verification performed in the agent sandbox: build, lint, formatting, type checking, Prisma validation, unit tests and embedded PostgreSQL integration checks. BullMQ/ioredis Queue/Worker constructor and shutdown smoke checks passed without connecting to a live datastore. Final verification: **76 unit tests passed (eight suites), 35 embedded PostgreSQL tests passed (three suites)**. Build, lint, formatting, explicit type checking and Prisma validation passed. Native PostgreSQL/Redis and live Telegram/AI checks remain pending on the host.

Docker/native sockets remain restricted here. The real PostgreSQL/Redis suite, expanded live model/tool checks, actual Telegram reminder delivery and native backup restore are **not claimed as passed**. No real user messages or paid model requests were sent during these checks. Native queue tests use a dedicated test database and random Redis namespace and never send to Telegram.

Remaining owner inputs: first work system and concrete workflow, always-on hosting availability, and Obsidian vault/devices. The laptop pilot is the unchanged hosting default pending that answer. Voice, recurrence, briefings, Obsidian synchronization, work connectors, research and career integrations remain future milestones. No deployment or external account mutation was performed.

Date: 2026-10-14. Implementation is present and locally verified as described below. Native deployment and live credential checks remain blocked; this is not a production-ready release claim.

## Follow-up — 2026-10-17

- The owner initialized Git and confirmed Docker access from a normal terminal.
- The owner reports the Telegram bot is responding after restarting the laptop and application. Detailed task/AI acceptance results are still pending.
- OpenClaw was removed through the host cleanup script; its inspected service, state directory, both Node installations and command shim are gone.
- GRAFF HQ's Telegram token and authorized owner are configured. OpenAI and DeepSeek keys remain empty, so AI creation is disabled.
- Added `node scripts/verify-native.js` to privately derive an isolated test connection from local `.env`, create/reuse `graffhq_test`, apply migrations and run native integration tests.
- Docker remains inaccessible from the agent sandbox. The helper must be run in the owner's normal terminal; no new native or live AI success is claimed.

The original verification results below are historical, from October 14.

## Implemented

- Saved the approved implementation plan and complete original specifications.
- Pinned Node/pnpm and dependencies; native ESM/strict TypeScript, Nest modules, lint/format/build/test scripts and CI workflow.
- Digest-pinned PostgreSQL 17 and Redis 7.4 Compose services, persistent volumes, loopback ports and health checks.
- Prisma 7 generated-client configuration, PostgreSQL adapter, initial migration, deadline/title constraints and owner-scoped indexes.
- Configuration validation, structured redacted logging, health/readiness and graceful shutdown that drains transports before disconnecting the database.
- Private-chat Telegram allowlist; `/start`, `/help`, `/addtask`, `/tasks`, `/done`, `/cancel` and expiring date clarifications.
- Durable polling offset and inbox, dedicated polling lock, processing leases, per-owner mutation locks, source-key idempotency, transactional replies and independent delivery retries.
- Separate OpenAI Responses and DeepSeek Chat Completions adapters; one strict `createTask` contract, no automatic provider failover, deterministic date resolution and command fallback.
- Shared $10/month configurable AI budget with transactional reservations/reconciliation, conservative uncertain-outcome accounting and 80% warnings.
- Seven-day content cleanup, 24-hour proposals, 30-day diagnostics, billing-month retention and minimal replay tombstones.
- Setup, architecture decisions, threat model, recovery procedures, backup exclusions and native restore instructions.

No Phase 2 integrations or fake workers were added. Redis is provisioned; BullMQ and the first useful worker arrive with reminders.

## Actual verification

| Command / check                                                                                        | Result                                                                                    |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `pnpm install --offline --frozen-lockfile --ignore-scripts`                                            | Passed after verified package-cache preparation.                                          |
| `pnpm db:generate`                                                                                     | Passed, Prisma client 7.10.0 generated.                                                   |
| `pnpm db:validate`                                                                                     | Passed.                                                                                   |
| `pnpm exec prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script`                 | Passed; initial migration generated, then explicit SQL CHECK constraints added.           |
| `pnpm lint`                                                                                            | Passed with supported ESLint 10.12.0 and TypeScript ESLint 8.71.2.                        |
| `pnpm format:check`                                                                                    | Passed, including this report.                                                            |
| `pnpm typecheck`                                                                                       | Passed.                                                                                   |
| `pnpm build`                                                                                           | Passed as part of both test commands.                                                     |
| `pnpm test`                                                                                            | **47 tests passed, six suites.**                                                          |
| `pnpm test:embedded`                                                                                   | **17 tests passed, three suites.**                                                        |
| `POSTGRES_PASSWORD=local-validation-placeholder docker compose config --quiet`                         | Passed without accessing the Docker daemon.                                               |
| `DATABASE_URL=postgresql://graffhq:local-test-placeholder@127.0.0.1:55439/graffhq_test pnpm db:deploy` | Blocked: P1001, native database unavailable. No native migration claimed.                 |
| `git init`                                                                                             | Blocked: `.git/hooks/` is on a read-only filesystem. No Git repository or commit created. |

Embedded tests apply the real SQL migration and exercise production services through Prisma's PostgreSQL adapter. They cover commands, owner isolation, transaction rollback, replay, stale leases, delivery outages, malformed model arguments, date-only AI actions, durable clarification/version/expiry/reuse, source handling, budget rejection, retention, polling offsets, module initialization/readiness/shutdown and snapshot restoration into a fresh database/client. Unit tests cover strict validation, date/timezone/DST boundaries, safe Unicode output, provider request contracts and AI outage handling.

The native suite is implemented and wired into CI. It additionally verifies concurrent source-key replay and cross-session polling locks. **It was not executed successfully here:** native socket creation is prohibited and no test database is available. PGlite is a development-only substitute, not a production fallback or proof of native pooling/concurrency safety.

The tests found and corrected a real Prisma/PostgreSQL issue: advisory-lock SELECTs returned `void`, which Prisma could not deserialize. Those statements now use `$executeRaw`. Expected simulated-outage diagnostics appear during passing tests; they do not indicate a live provider failure.

## Verification environment

The sandbox's normal package-manager networking failed with EAI_AGAIN. Public package metadata/archives were downloaded through the permitted download tool, archive integrity verified against the lockfile, and pnpm installed offline. Prisma's schema engine was downloaded from its official binary host and checked against its published SHA-256. Dependency lifecycle scripts were intentionally skipped in this constrained install; normal setup permits only the three listed Nest/Prisma build scripts.

The exact pnpm command prefix used for verification was:

```sh
PRISMA_SCHEMA_ENGINE_BINARY=/home/graff/CODE/graff-hq/.cache/schema-engine \
PATH=/home/graff/CODE/graff-hq/.cache/bin:/home/graff/.local/share/mise/installs/node/24.18.1/bin:$PATH \
XDG_CACHE_HOME=/home/graff/CODE/graff-hq/.cache \
/home/graff/.local/share/mise/installs/node/24.18.1/bin/node \
/home/graff/.local/share/mise/installs/node/25.0.0/lib/node_modules/pnpm/bin/pnpm.cjs <command>
```

The ignored `.cache/bin/pnpm` wrapper selects the already installed pnpm under Node 24 for nested scripts. This workaround is local to verification. Standard user setup is documented in README; no global tool configuration was changed.

Docker daemon access was denied. PostgreSQL 16 tools initialized an isolated temporary cluster, but both TCP and Unix socket startup were denied; no existing database was touched. No application secrets were supplied, inspected, committed or sent to providers. No paid API calls were made.

The session identifies itself as GPT-6 based Codex without a confirmed variant. No switch to GPT-6 Luna is claimed. The application's runtime model is independently configurable.

## Remaining release gates and limitations

1. Run in a writable Git checkout and initialize/version the project.
2. Enable normal Docker access, start Compose, apply the migration and run `pnpm test:integration` against a dedicated database.
3. Supply Telegram credentials and test each acceptance journey with an authorized and unauthorized account; verify second-process polling rejection.
4. Verify account access and natural-language accuracy separately for the chosen OpenAI and DeepSeek models. Mocked SDK tests do not prove live compatibility or model quality.
5. Complete a native backup/restore drill before daily reliance. The passing embedded snapshot test is not a native `pg_dump`/`pg_restore` drill.

Telegram delivery can duplicate after ambiguous network success. Workstation suspension delays work and can exceed Telegram's update retention. The budget is a configured estimate; provider price changes/shared-key spending need external controls. Natural-language intent classification can make mistakes despite strict effect validation. Task editing/deletion, additional languages, general chat and later integrations are intentionally absent from Phase 1.

Next milestone: close these release gates, then implement Phase 2A reminders with BullMQ scheduling, database outbox and reconciliation.
