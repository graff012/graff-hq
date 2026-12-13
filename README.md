# GRAFF HQ

A personal AI command center with private Telegram productivity and optional work sources. Version 0.3 adds scoped Odoo/GitHub/local Git/Gmail/Calendar reads and source-linked AI work briefings. See [current project status](PROJECT_STATUS.md) and [work connection setup](docs/WORK_INTEGRATIONS.md).

## Local setup

Requirements: Linux/macOS, Node 24.18.1, pnpm 10.19.0, Docker with Compose and permission to use its daemon. PostgreSQL and Redis ports default to 55432 and 56379 to avoid existing services.

```sh
mise trust
mise install
corepack enable
corepack prepare pnpm@10.19.0 --activate
pnpm install --frozen-lockfile
cp .env.example .env
```

Edit `.env`: set a local PostgreSQL password in both `POSTGRES_PASSWORD` and `DATABASE_URL`. Set your Telegram bot token and comma-separated numeric sender IDs. Never commit `.env`. An empty token starts database/health services without Telegram. A missing AI key disables natural-language creation while preserving commands.

```sh
docker compose up -d --wait
pnpm db:generate
pnpm db:deploy
pnpm build
pnpm start
```

Check `http://127.0.0.1:3000/health` for process health and `/ready` for migration history, Telegram and reminder readiness. The readiness check reads `prisma/migrations` relative to the working directory, so run the application from the project directory and include those files in deployments. It does not detect arbitrary manual schema changes. A BullMQ worker runs inside the modular monolith, so `pnpm start` runs the complete laptop pilot. Redis outages degrade reminder readiness while task/note commands remain usable. `pnpm dev` rebuilds and starts; it does not watch files.

Use an independent test bot for development. Start exactly one process per bot token. An advisory lock rejects a second local consumer. An existing webhook must be removed deliberately before polling can start. Webhook support is a later transport change.

## Using the bot

Work commands: `/connections` checks setup, `/work [source]` reads records, and `/briefing [source]` creates an AI briefing. Sources are `all`, `local`, `github`, `odoo`, `gmail`, `calendar`. Start with [WORK_INTEGRATIONS.md](docs/WORK_INTEGRATIONS.md) to configure accounts. Local Git metadata for GRAFF HQ is the initial allowlisted source; other work folders/accounts require explicit configuration.

Scheduled work briefings are available with `SCHEDULED_BRIEFINGS=morning` (08:00) or `both` (08:00 and 19:00), using the work owner's timezone. They are off by default, require the laptop and bot to run, and skip missed slots after two hours. See [the setup guide](docs/WORK_INTEGRATIONS.md) for details.

| Input                                               | Behavior                                                              |
| --------------------------------------------------- | --------------------------------------------------------------------- |
| `/start`, `/help`                                   | Show commands.                                                        |
| `/addtask Read NestJS docs`                         | Save the literal title without an AI request.                         |
| `/tasks`, `/tasks 2`                                | List open tasks in pages of ten.                                      |
| `/done 1`                                           | Complete your task #1; repeat safely.                                 |
| `Add a task to finish the database schema tomorrow` | Ask the selected AI provider for one validated `createTask` proposal. |
| `/cancel`                                           | Discard pending date clarification.                                   |

Supported natural-language deadline expressions: `today`, `tomorrow`, `YYYY-MM-DD`, optionally followed by `HH:mm` or `at HH:mm` in 24-hour format. Dates use the owner's timezone, initially `Asia/Tashkent`. Date-only deadlines have no invented clock time. Relative dates use the original Telegram message timestamp. Ambiguous expressions prompt for `confirm <proposal-id> YYYY-MM-DD [HH:mm]`; proposals expire after 24 hours. Plain commands remain available during clarification.

Task confirmations and lists display deadlines as **today**, **tomorrow**, or a weekday later in the current Monday–Sunday week. Deadlines from next week onward and past dates use `YYYY-MM-DD`. Today/tomorrow labels take priority across week boundaries. Timed deadlines also show the local time and timezone. These labels update when the task is displayed.

The assistant accepts one action per text or voice message, with an explicit confirmation flow for one task and one note together. Natural task reads/completion, notes, one-off and recurring reminders, work snapshots, AI work briefings, saved research links and read-only job search are supported. Public Telegram channel posts forwarded by the owner can be saved as untrusted research references. Voice requires an OpenAI API key and the setup described in [VOICE_INPUT.md](docs/VOICE_INPUT.md). Other compound actions, automatic channel monitoring, task deletion and general AI chat are later increments. Natural-language classification and live voice input still require evaluation against your chosen models.

Use `/plan <task> | <note>` to review a task and note together and confirm before either is saved. The planned task has no deadline; see [COMPOUND_PLANS.md](docs/COMPOUND_PLANS.md).

For research, use `/research add <https-url> [your note]`, `/research` or `/news` to list saved links, and `/digest research` for an on-demand digest. User-provided links are not fetched; see [RESEARCH.md](docs/RESEARCH.md). Optional on-demand [X Search](docs/X_SEARCH_ADAPTER.md) is disabled until explicitly configured. HH's public vacancy API is closed to job seekers, so `/jobs` and automatic HH search are unavailable; configure HH Autosearch and use `/hhalerts` instead. Private preferences, [vacancy tracking](docs/CAREER_TRACKING.md) and [application drafts](docs/CAREER_DRAFTS.md) remain available.

To have GRAFF HQ watch HeadHunter for you, configure HH **Autosearch** with email notifications, re-run `pnpm google:connect` granting Gmail read access, and use `/hhalerts`. HH's job-seeker API is closed; no HH password, token, or browser automation is used. See [HH_ALERTS.md](docs/HH_ALERTS.md).

### Notes and reminders

```text
list my tasks
show my overdue tasks
finish the Polychemicals task
save a note: Automate the weekly Polychemicals report
find notes about Polychemicals
remind me tomorrow at 9am to check the report
show my reminders
cancel reminder 2
```

Deterministic commands: `/today`, `/tasks [open|done|all] [page]`, `/note <text>`, `/notes [search]`, `/viewnote <number>`, `/remind tomorrow 09:00 <message>`, `/remind in 30 minutes <message>`, `/reminders [all] [page]`, and `/cancelreminder <number>`. Use `/notes --page <number> [search]` for additional note pages. Notes are retained as explicitly saved knowledge. Multiple matching task titles require a task number.

Reminder clarification preserves intent: “remind me to check the report” → “tomorrow” → “9am” schedules the same reminder. Today/tomorrow expressions use the corresponding message time; a time-only clarification preserves the previously chosen calendar date. Bare weekdays mean their nearest occurrence including today; `next <weekday>` means the following Monday–Sunday week.

`REMINDERS_ENABLED=true` enables the embedded worker, `REMINDER_RECONCILE_MS=5000` controls publication/recovery scans, and `QUEUE_PREFIX=graff-hq` isolates queues alongside `NODE_ENV`. Use a distinct prefix for independent installations. Queue payloads contain reminder IDs, not private messages. PostgreSQL schedules are rebuilt after Redis loss. Cancelled reminders cannot be materialized; an already-started delivery may still arrive. Transient reminder-delivery failures retry until successful or expired by the seven-day delivery-content policy; permanent failures are visible in `/reminders`.

The app, Redis and network must be available for timely delivery. An offline laptop cannot send a reminder. Past-due schedules catch up on restart and show their original scheduled timestamp. Queue timing is not a hard real-time guarantee. Daily and weekly recurring schedules are described in [RECURRING_REMINDERS.md](docs/RECURRING_REMINDERS.md). The optional one-way Markdown export is described in [OBSIDIAN_SETUP.md](docs/OBSIDIAN_SETUP.md).

## AI configuration and costs

| Variable                                              | Default / meaning                                                             |
| ----------------------------------------------------- | ----------------------------------------------------------------------------- |
| `LLM_PROVIDER`                                        | `openai`, `deepseek`, or `none`. No automatic provider failover.              |
| `OPENAI_API_KEY`, `OPENAI_MODEL`                      | OpenAI Responses; default model `gpt-6-luna`.                                 |
| `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`                  | DeepSeek Chat Completions tool adapter; default `deepseek-flash`.             |
| `LLM_MONTHLY_BUDGET_USD`                              | `10`, shared across this application's providers, UTC billing months.         |
| `LLM_TIMEOUT_MS`                                      | `30000` per attempt; maximum two attempts for transient HTTP errors.          |
| `LLM_MAX_OUTPUT_TOKENS`                               | `1024`, including the provider's applicable output accounting.                |
| `*_INPUT_USD_PER_MILLION`, `*_OUTPUT_USD_PER_MILLION` | Configured billing estimates; update when changing models or provider prices. |

Provider-specific variables replace the generic `LLM_MODEL`/`LLM_API_KEY` placeholders in the initial specification. Only the selected provider receives input. Existing tasks and other history are not sent; only the current input and a small policy/schema context are included. OpenAI response storage is disabled. Provider retention terms remain outside this application.

The application reserves a conservative request estimate before calling AI, reconciles known token usage, and keeps uncertain requests charged against the budget. An 80% threshold logs a warning. Requests that cannot fit the remaining budget are blocked. This is an application estimate, **not a guaranteed provider invoice cap**; configure provider-side controls as well. Keys shared with other applications have spending outside this ledger.

Verify access and billing against [OpenAI's model documentation](https://developers.openai.com/api/docs/models/gpt-6-luna) and [DeepSeek's pricing](https://api-docs.deepseek.com/quick_start/pricing/). Account/model availability is not assumed. Voice uses the shared AI budget; future xAI search needs its own cost controls before activation.

## Configuration and validation

`.env.example` lists every setting. `DATABASE_URL` is required. `TELEGRAM_ALLOWED_USER_IDS` is required when a token is set; values remain strings to avoid integer overflow. `HOST` defaults to loopback and `PORT` to 3000. `TZ` must be an IANA timezone and sets the initial timezone for newly registered owners; existing users retain their stored timezone. `REDIS_URL` reserves the Phase 2 connection setting.

Invalid configuration reports variable names without values. Bot access is restricted to allowlisted private-chat senders. Each service rechecks the active owner. Input is limited to 4,096 characters, task titles to 300, descriptions to 2,000. More than 20 accepted inputs per owner per minute are handled without model calls.

## Architecture

```mermaid
flowchart LR
  Telegram --> Auth[Private chat + allowlist]
  Auth --> Inbox[PostgreSQL durable inbox]
  Inbox --> Dispatcher
  Dispatcher --> Commands
  Dispatcher --> AI[OpenAI / DeepSeek proposal]
  AI --> Policy[Zod + date + authorization rules]
  Commands --> Tasks[Task service]
  Policy --> Tasks
  Tasks --> DB[(PostgreSQL)]
  DB --> Outbox[Transactional reply outbox]
  Outbox --> Telegram
```

Nest modules: config, database, auth, tasks, productivity, research, career, work, LLM, orchestrator, Telegram and common diagnostics. Application services receive internal owner/request contexts, not grammY contexts. Future interfaces reuse those services. The tool catalog lives in `src/tools/catalog.ts`; schemas validate arguments before owner-scoped services execute them. The server supplies identity and reminder destinations. Model output cannot directly access SQL, files or a shell. Work and vacancy reads run before transaction locks; a separate tool-free structured response synthesizes verified work records.

Updates are committed before the next Telegram fetch confirms them. Processing leases recover abandoned work. Task changes, input completion and reply creation share one transaction; a reply cannot claim success before persistence. A unique source key and per-owner lock protect task creation against replay. Delivery retries do not re-execute tasks.

Telegram delivery can duplicate if the network fails after Telegram accepted a message. Inputs can be lost if the workstation stays offline beyond Telegram's update retention. Reminders will require a continuously available host for dependable timing. See [architecture decisions](docs/ARCHITECTURE_DECISIONS.md) and [operations](docs/OPERATIONS.md).

## Verification

```sh
pnpm db:generate
pnpm db:validate
pnpm lint
pnpm format:check
pnpm typecheck
pnpm build
pnpm test
pnpm test:embedded
```

The embedded suite applies the real migration and runs application services through Prisma and its PostgreSQL adapter against PGlite. It also boots the Nest module graph. Its test-only bridge uses one embedded connection, so it cannot establish native connection-pool or cross-process lock behavior. Native integration tests remain mandatory before release.

Create an isolated test database with a name starting `graffhq_test`:

For the default local Compose setup, run this helper from a normal terminal:

```sh
node scripts/verify-native.js
```

It reads credentials privately from `.env`, creates or reuses `graffhq_test`, applies migrations, and runs the native suite. The suite clears that dedicated test database. It makes no AI requests. For a custom test database, use the manual setup below.

```sh
docker compose exec postgres sh -c 'createdb -U "$POSTGRES_USER" graffhq_test'
export TEST_DATABASE_URL='postgresql://graffhq:YOUR_LOCAL_PASSWORD@localhost:55432/graffhq_test'
export TEST_REDIS_URL='redis://localhost:56379'
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:deploy
pnpm test:integration
```

The native suite truncates that dedicated test database and refuses a differently named database. Queue verification also requires `TEST_REDIS_URL`; `scripts/verify-native.js` obtains it from local configuration. CI provisions PostgreSQL 17 and Redis, and runs all suites. Native tests cover delayed jobs and reconstruction after deleting only a random test queue namespace. CI must be executed on the actual repository host; a checked-in workflow is not evidence that it passed.

Manual smoke checks with real credentials:

1. Confirm `/start` and `/help`, then create/list/complete a command task.
2. Create a natural-language task due tomorrow and inspect its local date.
3. Try an unauthorized account and a group chat: no records or paid calls should result.
4. Restart with pending input/replies; verify recovery. Start a second process and verify lock rejection.
5. Disable the AI key and repeat deterministic commands.
6. Follow the backup/restore drill in `docs/OPERATIONS.md`.

Mark all credential-dependent checks unexecuted until observed. A milestone is done only after its relevant checks pass, migrations and environment changes are documented, and remaining blockers are explicit.

## Privacy and next release

Recoverable input/reply content expires after seven days, clarification after 24 hours, redacted execution metadata after 30 days. Budget rows are retained through the current billing month and otherwise cleaned after 30 days. Minimal update/source tombstones remain for idempotency. Tasks remain until deliberate administrative deletion; no destructive bot tool is exposed. Backups exclude transient input/proposal/reply data.

Next: verify voice, recurring reminders, Obsidian export and work accounts on the laptop, then continue with sourced research and career features. Laptop-first hosting is the selected deployment path. The updated sequence is in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md), with current capabilities in [PROJECT_STATUS.md](PROJECT_STATUS.md).
