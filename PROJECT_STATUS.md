# GRAFF HQ — current project status

Updated 2026-12-16. Current code version: **0.3.0**, with completed productivity CRUD, Telegram inline buttons, `/budget` & proactive operator alerts, unified PostgreSQL knowledge `/search` + grounded `/ask`, research, opt-in MTProto channel/group ingestion and confirmed DM read/send, career, HH email alerts, multi-instance Odoo, compound planning, live hourly Personal Command Center dashboard (`GET /`, `/api/dashboard`) + proactive daily todo reminders, containerization, and native backup verification increments.

## Implemented

| Capability           | Current behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Telegram foundation  | Owner-only private chats, durable input/reply & `callback_query` inline-button recovery (Confirm/Cancel, Done/Next, Snooze, Save), safe logs, health/readiness.                                                                                                                                                                                                                                                                                                                             |
| Tasks                | Create, list, filter by status/date/title, complete, reopen (`/reopen`), rename (`/edittask`), reschedule/clear due date (`/editdue`), and confirmed deletion (`/deletetask`).                                                                                                                                                                                                                                                                                                              |
| AI actions           | 23 typed Zod tools on OpenAI or DeepSeek, including task/note CRUD, confirmed delete proposals, `/budget`, unified `/search` & `/ask`, work briefings, and compound plans.                                                                                                                                                                                                                                                                                                                  |
| Notes                | Explicit capture, numbered notes, literal content preservation, search, `/viewnote`, `/editnote`, `/appendnote`, and confirmed deletion (`/deletenote`).                                                                                                                                                                                                                                                                                                                                    |
| Compound plans       | Atomic multi-action proposal and confirmation (`/plan`, `/confirmplan`, `proposeTaskAndNote`) committing task and note in a single transaction with 24-hour expiry + inline buttons.                                                                                                                                                                                                                                                                                                        |
| Reminders            | One-off, daily and weekly scheduling, listing, cancellation, and 1-tap Snooze (`1h` / `Tomorrow 09:00`). PostgreSQL persists intent; BullMQ/Redis handles delayed execution.                                                                                                                                                                                                                                                                                                                |
| Knowledge search     | Unified owner-scoped PostgreSQL `/search <query>` across tasks, notes, research links, and tracked jobs, plus citation-grounded `/ask <question>` with deterministic fallback.                                                                                                                                                                                                                                                                                                              |
| Operator alerts      | `/budget` monthly spend & provider breakdown plus proactive deduplicated Telegram alerts (`OPERATOR_ALERTS_ENABLED`) for 80%/100% budget, 5.5-day Google token age, failed alerts.                                                                                                                                                                                                                                                                                                          |
| Dates                | Today/tomorrow, weekdays, explicit dates, am/pm or 24-hour times, relative minutes/hours/days/weeks. Ambiguity asks for clarification.                                                                                                                                                                                                                                                                                                                                                      |
| Clarification        | A reminder request can continue over “tomorrow” and “9am” replies without forgetting its message.                                                                                                                                                                                                                                                                                                                                                                                           |
| Scheduled briefings  | Optional 08:00 morning and 19:00 evening work briefings, in the owner's timezone. Disabled by default.                                                                                                                                                                                                                                                                                                                                                                                      |
| Voice                | Telegram voice input through bounded OpenAI transcription and the shared AI budget; one action per message.                                                                                                                                                                                                                                                                                                                                                                                 |
| YouTube audio        | Opt-in local podcast audio extraction (`/ytaudio <url>`, bare YouTube link auto-trigger, `/ytaudio status`) via `yt-dlp` and `ffmpeg`, auto-splitting mono MP3 parts <=45 MB for Telegram.                                                                                                                                                                                                                                                                                                  |
| X video              | Opt-in local X (Twitter) video download (`/xvideo <url>`, bare X link auto-trigger, `/xvideo status`) via `yt-dlp` and `ffmpeg`/`ffprobe`, fast-remuxing or transcoding/segmenting MP4 parts <=48 MB for Telegram.                                                                                                                                                                                                                                                                          |
| Obsidian export      | Optional one-way Markdown export of the configured owner's saved notes into a selected local vault; never overwrites existing files.                                                                                                                                                                                                                                                                                                                                                        |
| Research             | Private research links, forwarded public channel posts, opt-in MTProto allowlisted channel/group sync (`/channels`, `/channels sync`, `pnpm tg:connect`), read-only DMs (`/tg unread`, `/tg read`), human-confirmed 1-on-1 sending (`/tgsend`, `/confirmsend`), note-based digests and opt-in X Search. Live provider/account access remains unverified.                                                                                                                                    |
| Career & alerts      | Private preferences, evidence-based drafts and vacancy tracking. HH's public search API is closed to job seekers; `/jobs` and API `/career alerts` redirect to `/hhalerts`.                                                                                                                                                                                                                                                                                                                 |
| HeadHunter alerts    | HH closed its job-seeker API. GRAFF HQ reads HH Autosearch emails through Gmail (`gmail.readonly`), accepts `@hh_rabota_bot` forwards, and queues deduplicated digests.                                                                                                                                                                                                                                                                                                                     |
| Vacancy tracking     | Private, owner-scoped vacancy status tracking (`/jobsave`, `/joblist`, `/jobstatus`) across `saved`, `reviewed`, `ignored`, and `applied`.                                                                                                                                                                                                                                                                                                                                                  |
| Work hub             | Read-only Local Git (up to 10), GitHub (up to 10), single or multi-instance Odoo (up to 5 via `ODOO_INSTANCES`), Gmail, and Calendar + source-linked AI briefings.                                                                                                                                                                                                                                                                                                                          |
| Packaging & recovery | Multi-stage unprivileged Alpine Docker container (`docker compose --profile app build` verified), `./data/credentials` mount, and native backup/restore drill (`pnpm db:drill`).                                                                                                                                                                                                                                                                                                            |
| Live Dashboard       | Calm self-contained web UI at `GET /` (docs moved to `GET /docs`), loopback/token-protected `/api/dashboard` & rate-limited `/api/dashboard/refresh`, hourly PostgreSQL snapshots (`DashboardSnapshot`, Migration #14), deterministic SWE job scoring (`scoreSoftwareEngineerJob`), Gmail important email filtering, opt-in X.com AI/tech news, once-daily Tech & Life reading curation, live Todos/Reminders/Ideas, and morning/evening Telegram todo reminders (`TODO_REMINDER_ENABLED`). |

## Verification summary (December 14, 2026)

| Verification check                 | Scope & environment                                                           | Result                                 |
| ---------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------- |
| `pnpm test`                        | Unit tests & mocked SDK contracts                                             | **20 suites passed, 181 tests passed** |
| `pnpm test:embedded`               | PGlite embedded PostgreSQL integration                                        | **25 suites passed, 128 tests passed** |
| `node scripts/verify-native.js`    | Native Docker PostgreSQL 17 + Redis 7.4                                       | **3 suites passed, 41 tests passed**   |
| `pnpm db:deploy`                   | Main `graffhq` database migrations                                            | **All 11 migrations applied**          |
| `pnpm typecheck`, `lint`, `format` | TypeScript 5.9 + ESLint 10 + Prettier                                         | **Passed** (0 errors)                  |
| `pnpm db:drill` & Docker app build | Last verified Dec 13 (10 migrations); re-run after 11th migration recommended | **Passed Dec 13**                      |

## Work integrations

All requested work categories are selected: Odoo (single or up to 5 instances via `ODOO_INSTANCES`), GitHub/local projects (up to 10 entries each), Gmail and Calendar. Their read adapters and source-linked AI briefing are implemented. The current GRAFF HQ repository is the initial local allowlist entry. External accounts require credentials and consent before live access can be claimed. Run `/connections`, `/work`, or `/briefing`.

Gmail contributes unread headers, Calendar contributes upcoming event metadata, GitHub contributes selected issues/PRs, and Odoo contributes assigned project tasks/activities. Work snapshots are private to one configured work owner, even when other Telegram users can access the bot. Briefing synthesis has no action tools and validates record references.

See [WORK_INTEGRATIONS.md](docs/WORK_INTEGRATIONS.md) for setup, data boundaries and the Google sign-in helper.

## Activate this increment

From the host terminal, stop any running bot process, then:

```sh
pnpm install --frozen-lockfile
docker compose up -d --wait
pnpm db:deploy
pnpm build
node scripts/verify-native.js
pnpm db:drill
pnpm start
```

All 15 migrations are applied when running `pnpm db:deploy` (after pulling Migration #15 `20261229000100_x_video`). The native verifier exercises `graffhq_test` and an isolated test Redis namespace. The backup drill verifies disaster recovery without risking live data.

Direct Telegram messages to try after startup:

```text
/help
list my tasks
save a note: Automate the weekly Polychemicals report
/plan Check the weekly report | Idea: add export script
find my notes about Polychemicals
remind me in 1 minute to check the report
/jobsave https://hh.uz/vacancy/12345 Backend role to review
/joblist
/draft Backend Developer | Example Co | TypeScript | Built microservices; Optimized SQL
```

See [recurring reminders](docs/RECURRING_REMINDERS.md), [voice input](docs/VOICE_INPUT.md), [Obsidian export](docs/OBSIDIAN_SETUP.md), [compound plans](docs/COMPOUND_PLANS.md), [career tracking](docs/CAREER_TRACKING.md), and [career alerts](docs/CAREER_ALERTS.md).

## Still to build, in order

1. Connect actual external work accounts (Google OAuth, Odoo, GitHub) and evaluate AI briefings against real daily workflows.
2. Verify live Telegram voice transcription and live recurring reminder notifications on the host device.
3. Verify live X/Grok API account access when credentials are provided.
4. Set up an HH Autosearch with email notifications, re-consent Gmail read access, and verify `/hhalerts` delivery live.
5. Deploy to VPS or containerized host with production monitoring, alerting, and automated encrypted offsite backup schedule.

No external account mutations, job applications or profile edits are enabled. Telegram remains the primary interface; core domain services and tools are designed for future additional interfaces.
