# Architecture decisions

## ADR 001 — Modular monolith and transports

Use one NestJS application and PostgreSQL. Modules own application behavior; Telegram performs authentication and input/output conversion. No service depends on grammY Context. The first release used one task tool; v0.2 extends the same boundaries with eight tools and an embedded BullMQ worker (ADR 008). Add graph orchestration or separate deployments when concrete workflow/load requirements justify them.

## ADR 002 — ESM and Prisma 7

Pin Node 24.18.1, TypeScript 5.9.3, NestJS 11.2.7 and Prisma 7.10.0. Preserve the approved major versions while using resolved stable patches. Native ESM/NodeNext matches the generated Prisma client. Explicit client generation is required, with `@prisma/adapter-pg` and bounded pool/connection settings. `prisma.config.ts` supplies CLI configuration. Custom PostgreSQL CHECK constraints supplement Prisma's supported schema. Revisit runtime/security patch pins regularly; update all Prisma packages together.

References: [Prisma 7](https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7), [Node releases](https://nodejs.org/en/about/previous-releases).

## ADR 003 — Deadlines are dates or instants

A date-only deadline cannot safely be encoded as midnight. Model NONE/DATE/TIME explicitly, enforce compatible null fields in SQL, keep dates as DATE and instants as TIMESTAMPTZ. Preserve the originating IANA timezone. Resolve relative expressions using the original input timestamp. Unsupported expressions, invalid calendar dates, DST overlaps/gaps and elapsed timed deadlines require clarification. English-only parsing is intentionally narrow and deterministic.

## ADR 004 — Durable input and output

Use grammY's API client with a sequential fetch/persist/confirm loop. A dedicated PostgreSQL session holds the polling advisory lock. Store accepted input before advancing the durable offset. Process using expiring leases, with at most five infrastructure attempts. Keep AI/network calls outside transactions. Commit domain mutation, update completion, audit record and reply outbox together. Recheck leases under row lock before committing.

Per-owner transaction advisory locks and unique task source keys protect direct service replay. Inbox claiming blocks an owner's newer work while another lease is active. This is one processing loop per bot, not a general distributed workflow engine. Terminal failures remain inspectable for seven days of input retention. An uncertain Telegram send may duplicate delivery; external exactly-once delivery is not claimed.

Reference: [grammY reliability](https://grammy.dev/advanced/reliability).

## ADR 005 — Provider proposals and explicit routing

OpenAI Responses and DeepSeek Chat Completions have separate small adapters. One internal proposal type separates providers from domain policy. Zod enforces strict `createTask` arguments; owners/source keys cannot be model inputs. The server resolves date expressions, authorizes again and executes one approved tool. There is no silent fallback to another provider. Commands and clarifications continue without AI. Uncertain/non-task outputs receive a capability response, not a generated claim of success.

Use conservative transactional cost reservations under one monthly lock. Unknown billing outcomes retain their reservation. Application pricing is configurable; provider invoice limits and external shared-key spending cannot be guaranteed by this ledger.

Version 0.2 adds task reads/completion, notes and one-off reminders to the same proposal contract. Arguments are validated against a closed catalog; original task proposals remain compatible. Read results and successful writes receive deterministic application responses. Missing reminder dates/times use durable owner-bound clarification state, so follow-ups do not incur another model request. Tool schemas are included in conservative input-cost reservations.

Reference: [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling).

## ADR 006 — Privacy and integration boundaries

Allowlisted private chats only, owner-scoped queries throughout, secret/message redaction and bounded retention. OpenAI response storage disabled. No full conversation history is retained for model memory. Quotes/source content remain untrusted; forwarded messages do not enter the Phase 1 model path. Future URL retrieval requires destination/redirect checks, OAuth and MTProto require encrypted credentials, and destructive/external actions require expiring owner-bound approvals.

Obsidian starts as a local Markdown sink with a verified separate synchronization mechanism. Research source permission metadata and real citations are required. Native website/app authentication must be designed when an additional interface is actually introduced.

## ADR 007 — Verification under sandbox limits

The implementation environment cannot open database or HTTP sockets and cannot access Docker. Add PGlite only as a development dependency. Its test bridge drives the production Prisma adapter and services against embedded PostgreSQL and the real migration. It found a Prisma void-result issue missed by mocks. Keep a separate native integration suite for concurrency, pooling and session-lock verification; embedded success cannot replace that release gate. No production database fallback is introduced.

## ADR 008 — Durable one-off reminders and explicit notes

PostgreSQL reminder rows are the durable scheduling outbox. A periodic reconciler publishes deterministic ID-only jobs into BullMQ 6/Redis. Queue failure or loss does not erase intent; pending rows reconstruct jobs. A due job locks the reminder, checks its current status and owner, atomically creates one Telegram outbox record, and marks the reminder READY. The existing delivery loop owns all external sends and records SENT/FAILED together with delivery state. Cancellation takes locks in Reminder → OutboundMessage order and refuses to claim success after delivery starts. It prevents a pending delivery from being claimed. Retries cannot create another domain reminder or notification row, though an ambiguous Telegram response can still duplicate external delivery.

The worker runs inside the modular monolith for the laptop pilot, starts only with Telegram/reminders enabled, and exposes readiness. It can later move to a separate entrypoint without changing reminder or delivery services. Notes are explicitly saved domain data with independent owner-local numbers, source keys and private search. Voice, recurrence, Obsidian synchronization and external work data remain separate increments.

References: [BullMQ delays](https://docs.bullmq.io/guide/jobs/delayed), [connections](https://docs.bullmq.io/guide/connections), [production](https://docs.bullmq.io/guide/going-to-production).

## ADR 009 — Scoped work snapshots and tool-free analysis

Work connectors have fixed read operations and operator-owned scopes. Local Git reads use explicit repository roots and collect metadata without code contents or project execution. GitHub uses selected repositories; Odoo uses fixed assigned-work reads; Google uses metadata/event read scopes. Global work credentials are private to one configured work owner. Cached data and queued replies preserve this boundary.

Source IO and optional AI synthesis complete before opening the reply transaction. Snapshot reads have per-request and overall time bounds, response size limits, cache TTLs and visible failure states. Source records are data, never tool policy. A second structured, tool-free model call can recommend priorities but cannot act. Output references must resolve to actual snapshot records; link destinations and displayed record titles come from the server. Failures fall back to the factual snapshot. Both intent classification and work analysis use the monthly budget ledger.

Google sign-in is a desktop loopback flow with one-use state and PKCE. Refresh credentials are AES-GCM encrypted in an ignored mode-0600 file; a separate local `.env` key encrypts them. No account grant is assumed from another application's connector. Hosting will require secure transfer/rotation of these credentials and an appropriate production authorization arrangement.

The first work release was on demand. Account-specific live tests and real-data evaluations remain necessary before relying on connected sources or enabling external write actions.

## 010 — Scheduled briefings within the Telegram process

Daily briefings run in the existing Telegram runtime after it acquires its polling lock. They are disabled by default and use the designated work owner's saved timezone, the same scoped work reads and AI budget as on-demand briefings. PostgreSQL execution records and outbox rows are committed together with a stable bot/owner/date/slot key; a restart can recover the queued reply without repeating completed work. Work reads and AI calls occur outside the transaction. Delivery rechecks the owner, schedule configuration and message age.

At most today's 08:00 morning and optional 19:00 evening slots are eligible, for a two-hour window. This avoids replaying a backlog after a laptop shutdown. Queued briefings expire two hours after creation. A crash before the atomic commit may repeat an AI call on recovery, and ambiguous Telegram delivery can still duplicate a message. A live host test is still required; this design intentionally does not add another queue or database table.

## ADR 011 — Recurring reminder delivery

Daily and weekly reminders retain their local wall-clock time in PostgreSQL. Each occurrence uses a separate stable outbox key. A successful delivery advances the series to its next future slot; missed occurrences after extended downtime are coalesced. Cancellation locks the reminder before its delivery record and stops future attempts, while an already-started Telegram request may still arrive. PostgreSQL and Redis recovery preserve scheduled intent; external exactly-once delivery is not guaranteed. Native PostgreSQL/Redis verification remains a release gate.

## ADR 012 — Bounded voice input

Private allowlisted Telegram voice messages enter the existing durable inbox, then undergo a bounded download and Opus duration validation before transcription. OpenAI transcription is budgeted in the shared AI ledger and the resulting transcript follows the same validated single-action path as text. Audio is held in memory rather than stored on disk. A transcript remains subject to the existing inbox retention policy. Audio leaves the device for transcription; provider terms and a live account test apply.

## ADR 013 — Opt-in Obsidian export

PostgreSQL notes remain authoritative. When an owner explicitly selects an existing vault, a local reconciler publishes one stable-ID Markdown file per note in a managed subdirectory. Exclusive atomic publication and conflict checks preserve existing files and local edits; failures retry on the next pass. There is no automatic merge or import of Obsidian changes. A separate user-selected device sync mechanism is required and has not been verified.

## ADR 014 — Research references and optional X Search

Manual research links and notes are private owner-scoped PostgreSQL records. The application stores references without fetching them, and labels notes as user-provided. An explicitly enabled `/xsearch` command sends the selected topic to xAI. It returns only provider-cited X post URLs and does not treat them as verified claims. The work-owner boundary is rechecked before the request, after provider accounting and at delivery.

X Search reserves an amount from the shared AI budget before the paid request, records provider-reported actual ticks rounded up to ledger precision, and retains uncertain charges. The request ID is fenced against duplicate paid replays. Provider-side operations can cost more than the reservation; local accounting is not a hard billing cap. Search is disabled until configured and is never run automatically. Real account access and citation behavior require a live test.

## ADR 015 — Private career preferences

The owner explicitly stores roles, skills, area and remote preference. Vacancy search sends only its user-supplied query and selected geographic filter to HeadHunter; private role and skill preferences are used locally to explain literal matches against the returned page. Page-local scores are not an AI assessment or a judgment of eligibility. The provider may reject unauthenticated search; no job applications or account changes are made.

## ADR 016 — Digests, career alerts and forwarded research

Public Telegram channel posts forwarded to the bot are saved directly into the owner's private research links. Forwarded content is explicitly marked untrusted, bypassed by command/tool parsing, and excluded from automatic AI digest input to prevent prompt injection. On-demand research digests (`/digest` or `getResearchDigest`) synthesize only the owner's verified saved research notes without fetching live external URLs. Opt-in career alerts scan HeadHunter once daily against saved preferences, record seen vacancy IDs to eliminate duplicate alerts, and queue notification rows with stable transactional keys. Disabling alerts immediately cancels pending delivery rows.

## ADR 017 — Vacancy tracking and evidence-based application drafts

Saved vacancies (`/jobsave`, `/joblist`, `/jobstatus`) provide private, owner-scoped tracking across `saved`, `reviewed`, `ignored`, and `applied` states. Marking a job `applied` is strictly an internal user record; GRAFF HQ never communicates with employers, submits applications, or mutates third-party profiles. Application drafts (`/draft`) accept user-supplied experience facts and job requirements. When AI is available, it selects up to three relevant user-supplied facts using the shared budget; it never fabricates experience or external claims. A deterministic fallback selects the first facts if AI is unavailable.

## ADR 018 — Atomic compound operations (plans)

Compound actions that combine a task and an idea/note (`/plan` and `proposeTaskAndNote`) prepare an explicit two-part proposal for user review. The proposal expires after 24 hours. Creating the task and note requires explicit confirmation (`/confirmplan <id>`). Both writes are committed in a single database transaction: if either write fails, neither is committed. Tasks created from plans contain literal titles without computed due dates, and notes preserve user content verbatim.

## ADR 019 — Containerized packaging and backup verification

The production runtime is packaged as a multi-stage unprivileged Alpine Docker image with Node 24 LTS and FFmpeg for voice audio remuxing. Standard development uses the local Node process with Postgres and Redis containers, while Compose profiles (`app`, `full`) support complete containerized deployment. Operational backup readiness is verified via an automated native `pg_dump` and `pg_restore` drill (`pnpm db:drill`) that tests schema recreation, migration history, and record integrity against an isolated temporary database without risking live data.
