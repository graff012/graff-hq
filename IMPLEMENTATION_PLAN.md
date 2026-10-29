# GRAFF HQ implementation plan

Approved 2026-10-14. Initial specification: `docs/specifications/`.

## Decisions

Build a NestJS modular monolith with grammY, strict TypeScript, Prisma/PostgreSQL, Zod, and Redis infrastructure. Add BullMQ with the first reminder worker in Phase 2. Telegram is the first transport; application services and tool policies remain independent of it.

Pilot on the Linux workstation, English first, `Asia/Tashkent`. OpenAI is the default AI provider; DeepSeek is explicitly selectable. Combined application AI budget is $10/month. Commands work without AI. No automatic provider switching. Keep recoverable input at most seven days and redacted diagnostics 30 days.

## Architecture and contracts

Telegram authentication → durable inbox → command/orchestrator → validated tool proposal → owner-scoped services → PostgreSQL transaction → durable reply outbox → Telegram.

- Persist updates and polling offset before confirming updates upstream. One advisory-locked polling consumer per bot.
- Input processing uses leases and retries; mutations, completion state, and outbound replies commit together. No external calls inside transactions.
- Unique source-action keys prevent repeated task creation. Telegram replies can duplicate after an ambiguous send; do not promise exactly-once external delivery.
- Model output has no authority over owners, SQL, filesystem, network, or shell. Phase 1 exposes only `createTask`, at most once per input.
- Commands: `/start`, `/help`, `/addtask <literal title>`, `/tasks [page]`, `/done <number>`, `/cancel`; clarification uses owner-bound expiring proposals.
- Titles are trimmed and limited to 300 characters; descriptions to 2,000. Date-only deadlines use PostgreSQL DATE; timed deadlines use UTC TIMESTAMPTZ and the originating timezone. Resolve today/tomorrow against message receipt time. Clarify unsupported or ambiguous dates and past times.
- Tables: User, Task, TelegramUpdate, TelegramPollingState, PendingAction, OutboundMessage, ExecutionRecord, AiUsage. All domain queries are owner-scoped.
- Reserve maximum estimated AI cost transactionally before a request, reconcile known usage, keep uncertain reservations. Block AI at the budget boundary and warn at 80%. Provider account limits remain separate.
- Native ESM; Node 24 LTS, pnpm 10, NestJS 11, Prisma 7, PostgreSQL 17, Redis 7.4. Pin compatible patches and lock dependencies. Prisma uses the generated `prisma-client`, explicit output, config file and PostgreSQL driver adapter.

## Implementation milestones

| Milestone | Deliverable and acceptance gate                                                                                                   |
| --------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 0A        | Save plan/specs, pin toolchain; inspect Git/Docker prerequisites.                                                                 |
| 0B        | App/config/Compose/database/health/shutdown/logging/CI/docs; reproducible build and safe bad-config failure.                      |
| 1A        | Migrations, owner-scoped tasks and commands; create/list/complete without AI.                                                     |
| 1B        | Durable inbox/outbox, singleton polling, leases/recovery; duplicates and crashes create one task.                                 |
| 1C        | OpenAI and DeepSeek adapters, date parsing, clarification and budgets; malformed proposals cannot mutate data.                    |
| 1D        | Unit/integration/evaluation fixtures, smoke instructions, retention, backup/restore; checks evidenced and live blockers recorded. |
| 2A        | BullMQ reminder worker, outbox scheduling/reconciliation/cancellation; schedules recover after restart or Redis loss.             |
| 2B        | Voice transcription and notes; bounded audio, same tool policies, approved compound actions.                                      |
| 2C        | Local Obsidian writer and verified device synchronization; 08:00 morning/optional 19:00 evening briefings, opt-out.               |
| 3         | Manual research links, then Grok/X and allowlisted MTProto; real citations, deduplication, source permissions, outage handling.   |
| 4         | HH vacancy search, matching, alerts and drafts; explicit approval and verified OAuth before account mutations.                    |
| 5         | Scoped knowledge retrieval; LangGraph only when checkpoint/interrupt needs justify it; resumable effects and durable approvals.   |
| 6         | VPS app/worker deployment, secrets, HTTPS as needed, monitoring and restore drills.                                               |

Phase 0 + Phase 1 were the first release. On 2026-10-25 the owner requested continued implementation toward the complete platform. The current v0.2 increment adds natural-language task reads/completion, saved notes/search, and durable one-off reminders. Recurring reminders, voice, briefings and the first selected work connector follow. External integration choices depend on the owner's real workflows and available accounts. Security, backups and observability accompany every release.

## Current delivery sequence — 2026-10-25

1. **v0.2 daily productivity:** eight validated tools; conversational date clarification; task filtering; private notes; one-off BullMQ reminders with PostgreSQL reconciliation and cancellation. Apply the additive migration and verify against real PostgreSQL/Redis before relying on alerts.
2. **First work connector and briefings:** choose one high-value daily workflow from Odoo/Polychemicals, local/GitHub projects, or Google work tools. Read scoped real work data, let AI analyze retrieved results with record/source links, and combine it with saved tasks in useful briefings. Preserve explicit approval for external or destructive changes.
3. **Complete productivity inputs:** voice transcription, recurring reminders and Obsidian export. Connect a vault only after its location and device sync arrangement are known.
4. **Research and career:** implement attributable X/Telegram/manual LinkedIn ingestion, then HH search/matching/drafts with verified provider access.
5. **Always-on operation and advanced workflows:** add hosting, automatic startup, monitored backups and scoped retrieval/checkpoints as the verified workflows require them. The laptop pilot remains the default until an always-on host is selected.

## Work-source increment — v0.3, 2026-10-26

The owner selected all requested work sources: Odoo, GitHub/local projects, Gmail and Calendar. Keep the laptop pilot; move to hosting after the laptop release is complete. Obsidian is planned and its synchronization setup remains a later step.

- Implemented read adapters, explicit repository allowlists, a private work-owner boundary and on-demand work snapshots/AI briefings.
- Work IO runs outside reply transactions. Read-only structured synthesis cannot execute tools and must cite known record IDs. Missing sources stay visible; source data and output are bounded and budgeted.
- Google desktop authorization uses state/PKCE and encrypted, owner-only token storage. Live account verification requires owner configuration/consent.
- Scheduled morning and optional evening briefings are implemented behind `SCHEDULED_BRIEFINGS`, disabled by default. They use the owner's timezone and the existing private work briefing and outbox; live delivery is not yet verified. The scheduler considers only today's due slot during a two-hour window and drops stale queued deliveries.
- Voice transcription, daily/weekly recurring reminders and opt-in local Obsidian Markdown export are implemented. These require host testing, the pending recurring-reminder migration and (for Obsidian) an explicitly selected vault and separately verified device sync. Voice currently handles one action per message.
- A private user-submitted research link collection, opt-in on-demand X Search, and read-only HeadHunter vacancy search with private preferences are implemented. Apply the research and career migrations. User-submitted pages are not fetched or summarized; X Search returns only provider citations and requires separate setup. An unauthenticated HeadHunter search returned HTTP 403 during development; actual provider access remains to be verified.
- Research digests can suggest next steps using only user-provided notes and validated references; source pages are not fetched. Opt-in daily career alerts and explicit evidence-based application drafts are implemented. Apply the career-alert migration and verify real provider access, deliveries and backup restoration on the host.
- Next: activate actual accounts and evaluate real work briefings and productivity features, then expand sourced research ingestion and career matching. Source connectors begin with documented scoped reads; richer workflows follow concrete work examples and verified permissions.

Current feature status and remaining owner inputs are maintained in `PROJECT_STATUS.md`.

## Verification and operations

Run lint, typecheck, build, unit tests and isolated PostgreSQL integration tests. Verify owner isolation, invalid arguments, duplicate/concurrent updates, transaction failures, restart recovery, date boundaries, approval expiry/reuse, AI outages/budgets, safe formatting, cleanup and singleton locks. Apply migrations and restore a backup into an isolated database. No mock substitutes for transaction/uniqueness checks.

Manual acceptance: `/addtask Read NestJS docs` persists; `/tasks` lists; `/done <number>` completes; natural-language “Finish GRAFF HQ database schema tomorrow” creates one correct date-only task; replay creates none; unauthorized senders cannot access records or incur AI cost; commands survive AI disablement.

Record exact commands and results; mark credential-dependent checks not executed. Daily backups target a 24-hour recovery point. Workstation downtime delays work and can exceed Telegram's update retention. No successful live capability is claimed without testing.

## Environment at approval

Empty application workspace; unusable read-only `.git`; Docker socket denied; Node 25.9.0 installed with Node 24.18.1 available via mise; pnpm 10.19.0; PostgreSQL 16 server/client tools available. Use isolated PostgreSQL 16 for local verification if Docker remains unavailable; deployment uses 17. No credentials inspected or assumed.

The coding session identifies itself as GPT-6 based Codex, without a confirmed variant or direct model-switch capability. Runtime model selection is independent of the coding model.
