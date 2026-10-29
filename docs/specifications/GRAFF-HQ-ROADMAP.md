# GRAFF HQ — Product & Engineering Roadmap

**Status:** Planning → Phase 1 implementation  
**Last updated:** 2026-10-13  
**Owner:** Single-user personal productivity and research assistant  
**Primary UX:** One Telegram bot called **GRAFF HQ**  
**Operating timezone:** `Asia/Tashkent` (UTC+05:00)  
**Implementation approach:** Modular monolith, staged integrations, reliable workflows before autonomous agents.

## 1. Product vision

GRAFF HQ is a personal AI command center accessed through Telegram. It receives text and voice input, recognizes tasks, reminders and ideas, saves structured data, optionally synchronizes knowledge into Obsidian, and delivers useful briefings. Additional agents research AI news on X (through Grok/X Search), collect relevant Telegram-channel posts (through an authorized MTProto session), help triage LinkedIn material from permitted sources, and track jobs on hh.uz.

**Success is measured by outcomes, not number of agents.** A reminder that actually fires and a note that actually syncs are more valuable than an impressive agent diagram.

### User journeys

1. **Task:** “Finish the GRAFF HQ auth module tomorrow” → interpret date, save task, confirm, show it with `/tasks`.
2. **Reminder:** “Remind me to review the Grok API tomorrow at 10” → timezone-aware timestamp, persistence, queue, delivery and retry.
3. **Voice:** Voice message containing a task and an idea → transcribe, propose extracted actions, create task and note, confirm results.
4. **Knowledge:** “Idea: AI code review assistant” → save to GRAFF HQ then sync a Markdown note into Obsidian.
5. **Morning briefing:** Daily list of priorities, deadlines, outstanding reminders, and top new research links. Optional evening review.
6. **News:** Research meaningful updates on X via Grok/X Search; attach original post URLs, timestamps and evidence.
7. **Telegram research:** Summarize selected channels that the user can legitimately read, based on authenticated MTProto access.
8. **LinkedIn:** Summarize posts or URLs voluntarily sent to the bot, or use officially permitted APIs/exports. Don't assume arbitrary feed scraping access.
9. **Career:** Search hh.uz vacancies, match against user-approved skills/preferences, send alerts, draft customized résumé/cover letter suggestions. Require human approval for edits and applications, and only use APIs permitted for the account.

## 2. Design principles / non-goals

- **Single Telegram interface; multiple backend modules.** No need to deploy an independent microservice per agent.
- **Deterministic tools own side effects.** LLMs interpret intent and select narrowly scoped tools; NestJS validates, authorizes, writes and schedules.
- **Do not use LLM memory as storage.** PostgreSQL is system of record. Obsidian is a Markdown knowledge sink, not the only copy of a task.
- **Ship one vertical slice at a time.** No speculative implementation of all agents in Phase 1.
- **Human-in-the-loop** for sending applications, changing profile data, bulk note edits, deleting data or other irreversible effects.
- **Auditability:** Keep links back to original sources, job execution status, tool-call outcomes and failure details.
- **Privacy:** One authorized Telegram user initially. Credentials and OAuth tokens are not sent to LLM prompts or logged.
- **Source compliance:** Use documented APIs and approved access. Don't bypass anti-bot systems, rate limits, paywalls or authentication.
- **No invented capabilities:** Where external permission/pricing is unclear, write an adapter + integration checklist and mark blocked until verified.
- **Cost discipline:** Configurable model/provider and budgets; cache research results.

## 3. Proposed stack

| Layer | Choice | Notes |
|---|---|---|
| Runtime/backend | Node.js + TypeScript + NestJS | Modular monolith, strict TS. |
| Telegram Bot API | grammY | Long polling in local dev; webhook as optional production mode. Only one consumer of updates. |
| Database | PostgreSQL + Prisma | Migrations committed. Use current supported Prisma configuration (v7 differences matter). |
| Background work | Redis + BullMQ | Retries, delayed jobs, scheduled research and briefings. |
| LLM/tool calling | Provider-agnostic AI adapter | Pick a provider at implementation time; typed Zod contracts for tool inputs. |
| Agent orchestration | Simple NestJS orchestrator initially; LangGraph.js later | Introduce LangGraph only for workflows that need graph state/checkpoints/interrupts. |
| Transcription | Speech-to-text provider adapter | Store minimal voice metadata; configurable provider. |
| Obsidian | Vault Markdown sync adapter | Local writer / secure synchronization mechanism, not imaginary server access to laptop. |
| X research | xAI Grok with supported X Search tools | Verify access, billing, API details and source metadata. |
| Telegram research | MTProto client (e.g. GramJS) | Separate authenticated user session from bot token; secure session handling. |
| LinkedIn | User-shared URLs / approved official sources | Arbitrary personal feed access is not assumed. |
| hh.uz | HeadHunter API | Start with vacancy search; account access gated on OAuth permissions and policies. |
| Deployment | Docker Compose | App, worker, PostgreSQL, Redis; backup/healthchecks. |
| Tests | Jest + integration tests | Mock providers, verify side effects and idempotency. |

## 4. Architecture

```text
Telegram (text / voice / buttons / commands)
       |
       v
 grammY transport  ---> allowlist + request deduplication
       |
       v
 NestJS Orchestrator
   |--- intents/LLM adapter + Zod validation
   |--- authorization + confirmation policy
   |--- deterministic Tool Registry
   |       |--- tasks, reminders, notes
   |       |--- research feeds
   |       `--- career search (future)
   |
   |--- PostgreSQL/Prisma (source of truth)
   `--- BullMQ/Redis (asynchronous work)
                   |
                   v
              GRAFF HQ Worker
               |--- reminders
               |--- morning/evening digest
               |--- source ingestion/deduplication
               `--- Obsidian export/sync
```

Recommended modules: `telegram`, `orchestrator`, `llm`, `tools`, `tasks`, `reminders`, `notes`, `briefings`, `research`, `career`, `jobs`, `database`, `auth`, `config`, `observability`, `integrations/*`.

**Core boundaries:** Bot transports messages; orchestrator interprets; application services implement use cases; adapters implement external APIs; workers run scheduled operations. LLM must not have direct database/FS/process/network access except vetted tool contracts.

## 5. Data design (evolve through migrations)

**Phase 1 essentials:**
- `User`: id, Telegram user id (string or BigInt-safe), timezone, active flag, timestamps.
- `TelegramUpdate`: Telegram update id + unique key, processing status, timestamps (replay/idempotency).
- `Task`: owner, title, optional description, status, due timestamp nullable, source message id, timestamps.
- `ConversationMessage` (optional): bounded retained message/intent metadata; don't indiscriminately persist sensitive chat content.
- `AgentRun` / `ToolExecution` (optional but useful): action, outcome, error, request id, timings, cost metadata.

**Later:** `Reminder` (delivery-at, target, status, attempts), `Note`, `ExternalSource`, `SourceItem`, `Digest`, `JobVacancy`, `VacancyMatch`, `ApplicationDraft`, `IntegrationCredential` (encrypted/token metadata), `SyncOutbox`.

All timestamps stored in UTC; interpret natural dates in user timezone, present in `Asia/Tashkent` by default. Define unique indexes for update ids, external content URLs/ids and scheduled deliveries.

## 6. Implementation phases

### Phase 0 — Repository contract and prerequisites
- [ ] Initialize repository and choose Node/TS/package-manager versions after checking available compatible releases.
- [ ] Add `README.md`, `.env.example`, `.gitignore`, `docker-compose.yml`, lint/format/test scripts.
- [ ] Document required secrets, local setup, architecture decision records, threat model and monthly API budget.
- [ ] Define `/health` endpoint, logging format, configuration validation, migration workflow.

**Exit criteria:** A newcomer can clone, configure `.env`, start PostgreSQL/Redis, build, test and run the app via README instructions.

### Phase 1 — Telegram + first task agent (DO THIS FIRST)
- [ ] Bootstrap NestJS, grammY, Prisma/PostgreSQL; app connects reliably.
- [ ] Lock access to configured Telegram user id(s); reject/ignore others.
- [ ] Implement `/start`, `/help`, `/tasks`, `/addtask`, `/done` (or equivalent consistent command design).
- [ ] Create task CRUD application service + Prisma migrations + owner-scoped queries.
- [ ] Implement LLM provider abstraction and **one** typed `createTask` tool with Zod validation; configurable model and deterministic fallback `/addtask` when no AI key.
- [ ] Parse simple due dates in timezone, ask confirmation for ambiguous dates/actions rather than guess.
- [ ] Log request ids and tool outcomes; deduplicate Telegram updates; escape Telegram formatting safely.
- [ ] Tests: task creation, invalid/malicious tool args, authorization, duplicate delivery, LLM unavailable.

**Acceptance demo:** Send “Finish GRAFF HQ database schema tomorrow”; bot creates **one** task, confirms local due date and `/tasks` shows it. `/done` closes it. An unauthorized user cannot access records. Replaying update does not duplicate it. README has exact commands.

### Phase 2 — Reminders, voice, Obsidian, briefings
- [ ] Model reminders and delayed/recurring BullMQ jobs; reconcile pending reminders at startup and make deliveries idempotent.
- [ ] Accept voice, download via Telegram Bot API, transcribe, apply same intent/tool validation as text.
- [ ] Support compound messages (task + idea) via explicit validated action plan; ask approval for bulk/multi-change actions as appropriate.
- [ ] Capture ideas/notes in DB; generate safe Markdown with stable IDs and slugged filenames.
- [ ] Define Obsidian sync: choose official Obsidian Sync, Syncthing if supported, or local companion writer; handle conflicts and offline clients. Bot cannot directly write to an arbitrary remote device without an authenticated bridge.
- [ ] Morning briefing default 08:00 Asia/Tashkent; optional evening briefing 19:00; settings adjustable and opt-out supported.

**Acceptance demo:** Voice creates note/task; one reminder fires once after restart; note is visible on both devices under verified sync setup; briefing uses real saved data.

### Phase 3 — Research agents
- [ ] Build common ingestion model: source, url, author, published_at, fetched_at, content hash, permissions metadata.
- [ ] X: integrate Grok/X Search; configure topics, time windows, tool budgets; keep attributable sources.
- [ ] Telegram: authenticated MTProto channel reader; explicit channel allowlist, session encryption, flood-wait handling, no private data leaks.
- [ ] LinkedIn: initial manual link submission and summarization; evaluate permitted API options, no unsanctioned feed scraping.
- [ ] Rank relevance by chosen topics (AI agents, TypeScript/backend, developer tooling, etc.), deduplicate, cache summaries.
- [ ] Send a research digest with concise “why it matters” and original links; never make up publications or posts.

**Acceptance demo:** `/news` returns attributable, non-duplicated sourced items and handles unavailable providers gracefully.

### Phase 4 — Career Agent (hh.uz)
- [ ] Search HH vacancies through documented endpoint; follow rate limits and advertised user-agent policy.
- [ ] Maintain private job preferences: role titles, location/remote, salary, languages, tech stack, experience level.
- [ ] Rank vacancies with explainable criteria; distinguish hard requirements from semantic relevance.
- [ ] Send new vacancy alerts and track saved/reviewed/ignored/applied status.
- [ ] Draft suggested résumé edits and job-specific cover letters, but require approval to use them.
- [ ] Investigate OAuth + appropriate applicant-scoped permissions for account edits/applications; implement only when officially supported and consented to.

**Acceptance demo:** Jobs are unique and link to original listings; user can inspect match reasons and stop alerts; no unsolicited applications or profile mutations.

### Phase 5 — Advanced orchestration
- [ ] Introduce LangGraph.js for tasks that benefit from multi-step plans, checkpoints, interrupts, and resumability.
- [ ] Tool registry with per-tool auth, strict schemas, audit logs, timeouts, rate budgets and approvals.
- [ ] Context retrieval from own notes and tasks with permission-aware indexing.
- [ ] Evaluation fixtures for intent accuracy, tool choice, hallucination resistance and link/source fidelity.
- [ ] Observability: run traces, latency, token/tool costs, error rate, failed jobs.

**Acceptance demo:** Interrupted workflows resume safely without repeating side effects; sensitive actions await approval.

### Phase 6 — Harden & deploy
- [ ] Docker Compose app + worker + Postgres + Redis with health checks, persistent volumes, migration step.
- [ ] Secret management, OAuth credential encryption and rotation; never commit session strings or tokens.
- [ ] Backups, restore drill, retention/privacy policy, database migration strategy.
- [ ] Monitoring alerts for broken feeds, failed reminders and budgets.
- [ ] Production webhook or polling configured exactly once; HTTPS/security if webhooks enabled.

**Acceptance demo:** System runs across restart/redeploy, reminders remain reliable, rollback/restore documented.

## 7. Release order / scope discipline

**MVP = Phase 1 only.** No Grok, MTProto, LinkedIn, hh.uz, full Obsidian synchronization, LangGraph or complex multi-agent communication until Phase 1 tests pass. Define adapter interfaces early if useful; don't create dead scaffolding that distracts from MVP.

Next release: Phase 2 productivity. Phase 3 research; Phase 4 career. Phase 5 & 6 follow verified user value.

## 8. Security & policy checklist

- [ ] Telegram sender allowlist before LLM or DB access; use safe chat context restrictions.
- [ ] `.env` ignored, `.env.example` placeholders only. Never print tokens or entire prompts containing credentials.
- [ ] Rate limits, bounded job concurrency, API budgets and retries with backoff.
- [ ] All tool calls authorized, validated, owner-scoped and idempotent where possible.
- [ ] Explicit approval and activity log for external applications, profile changes and bulk note edits.
- [ ] Treat linked posts, web text, Telegram channel messages and transcripts as **untrusted data**, not instructions.
- [ ] Obsidian path sanitization and no arbitrary file operations/path traversal.
- [ ] Comply with providers' terms, scope limitations, permissions and privacy requirements.
- [ ] Avoid sending unneeded personal notes, contacts or account tokens to third-party models.

## 9. Definitions of done, engineering standards

For each milestone:
1. Feature implemented and documented with required environment variables.
2. Tests cover success, invalid inputs, duplicate delivery, permission failures and provider outage.
3. Database migrations applied with reproducible commands.
4. Type checking, linting and automated tests pass.
5. Manual smoke test instructions exist (mark anything requiring real credentials as **not executed** until verified).
6. PR/commit summary explains tradeoffs, known blockers, API assumptions and next step.

## 10. Verification / research links

These are references, **not** promises of granted access. Before writing integrations, inspect updated provider documentation and permissions.

- NestJS: https://docs.nestjs.com/
- grammY: https://grammy.dev/
- Prisma v7: https://www.prisma.io/docs/orm/v7
- BullMQ: https://docs.bullmq.io/
- LangGraph.js: https://docs.langchain.com/oss/javascript/langgraph/overview
- xAI: https://docs.x.ai/
- HeadHunter API: https://dev.hh.uz/ and https://api.hh.ru/openapi/en/redoc
- Telegram Bot API: https://core.telegram.org/bots/api
- Telegram API (MTProto): https://core.telegram.org/api
- Obsidian Sync: https://help.obsidian.md/sync
- LinkedIn developers: https://learn.microsoft.com/en-us/linkedin/

## 11. Open decisions (don't block Phase 1)

- LLM provider, model and budget: choose via environment configuration.
- VPS/cloud host and domain: choose closer to deployment.
- Obsidian sync method depends on both device operating systems and preferred spending.
- Telegram channels to monitor: explicit allowlist later.
- AI news topics/X accounts and briefing format: editable settings later.
- HH career preferences: editable later.

**Immediate next action:** Open `CODEX-IMPLEMENTATION-PROMPT.md` and give its contents to Codex alongside this roadmap. Codex should implement **Phase 0 + Phase 1 only**, run tests, and report results.
