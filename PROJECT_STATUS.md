# GRAFF HQ — current project status

Updated 2026-10-29. Current code version: **0.3.0**, with completed productivity, research, career, compound planning, containerization, and native backup verification increments. Automated and native integration verification have both passed.

## Implemented

| Capability           | Current behavior                                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Telegram foundation  | Owner-only private chats, durable input/reply recovery, safe logs, health/readiness.                                                                                     |
| Tasks                | Create, list, filter by status/date/title, and complete by number or a unique title phrase.                                                                              |
| AI actions           | Typed tools on OpenAI or DeepSeek, including work briefings, research references and read-only career search.                                                            |
| Notes                | Explicit text/idea capture, numbered notes, literal content preservation, private search and retrieval.                                                                  |
| Compound plans       | Atomic multi-action proposal and confirmation (`/plan`, `/confirmplan`, `proposeTaskAndNote`) committing task and note in a single transaction with 24-hour expiry.      |
| Reminders            | One-off, daily and weekly scheduling, listing and cancellation. PostgreSQL persists intent; BullMQ/Redis handles delayed execution and an outbox delivers notifications. |
| Dates                | Today/tomorrow, weekdays, explicit dates, am/pm or 24-hour times, relative minutes/hours/days/weeks. Ambiguity asks for clarification.                                   |
| Clarification        | A reminder request can continue over “tomorrow” and “9am” replies without forgetting its message.                                                                        |
| Scheduled briefings  | Optional 08:00 morning and 19:00 evening work briefings, in the owner's timezone. Disabled by default.                                                                   |
| Voice                | Telegram voice input through bounded OpenAI transcription and the shared AI budget; one action per message.                                                              |
| Obsidian export      | Optional one-way Markdown export of the configured owner's saved notes into a selected local vault; never overwrites existing files.                                     |
| Research             | Private research links, forwarded public channel posts, note-based digests and opt-in X Search. Live provider access remains unverified.                                 |
| Career & alerts      | Private preferences, read-only HH search, opt-in daily job alerts, and evidence-based reviewable application drafts (`/draft`).                                          |
| Vacancy tracking     | Private, owner-scoped vacancy status tracking (`/jobsave`, `/joblist`, `/jobstatus`) across `saved`, `reviewed`, `ignored`, and `applied`.                               |
| Packaging & recovery | Multi-stage unprivileged Alpine Docker container, native Compose profile support, and verified automated native backup/restore drill (`pnpm db:drill`).                  |

## Verification summary (October 29, 2026)

| Verification check              | Scope & environment                             | Result                                   |
| ------------------------------- | ----------------------------------------------- | ---------------------------------------- |
| `pnpm test`                     | Unit tests & mocked SDK contracts               | **18 suites passed, 158 tests passed**   |
| `pnpm test:embedded`            | PGlite embedded PostgreSQL integration          | **19 suites passed, 97 tests passed**    |
| `node scripts/verify-native.js` | Native Docker PostgreSQL 17 + Redis 7.4         | **3 suites passed, 41 tests passed**     |
| `pnpm db:drill`                 | Native `pg_dump` & `pg_restore` drill in Docker | **Passed** (8 migrations, data verified) |
| `pnpm db:deploy`                | Main `graffhq` database migrations              | **All 8 migrations applied**             |
| `pnpm lint` & `format:check`    | ESLint 10 + Prettier code hygiene               | **Passed** (0 errors)                    |

## Work integrations

All requested work categories are selected: Odoo, GitHub/local projects, Gmail and Calendar. Their read adapters and source-linked AI briefing are implemented. The current GRAFF HQ repository is the initial local allowlist entry. External accounts require credentials and consent before live access can be claimed. Run `/connections`, `/work`, or `/briefing`.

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

All 8 migrations are applied to `graffhq`. The native verifier exercises `graffhq_test` and an isolated test Redis namespace. The backup drill verifies disaster recovery without risking live data.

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
4. Evaluate live HeadHunter API integration and real vacancy matching with provider credentials.
5. Deploy to VPS or containerized host with production monitoring, alerting, and automated encrypted offsite backup schedule.

No external account mutations, job applications or profile edits are enabled. Telegram remains the primary interface; core domain services and tools are designed for future additional interfaces.
