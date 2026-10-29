# Operations and threat model

## Startup, migrations and recovery

Work account setup is in `WORK_INTEGRATIONS.md`. Apply all pending migrations, including the recurring-reminder, research and career-preference migrations. Work connectors are optional and do not gate process startup. `/connections` checks local setup; `/work` verifies data access. They are private to the designated work owner, including queued-response delivery checks after a role/configuration change.

Google refresh credentials are stored encrypted in the ignored `data/credentials/` directory, with a separate `.env` encryption key. Keep both private and back them up separately. Reauthorize if the encryption key is lost or Google revokes/expires access. A future server migration must transfer these secrets securely and revisit the desktop sign-in arrangement; account grants are not inferred from another application's plugins.

Run `pnpm db:deploy` before starting the app. Use `pnpm db:migrate --name <change>` only on a disposable development database when creating migrations. Commit migrations and generated SQL constraints, not the generated client. Back up before applying a production migration. Prefer additive migrations and an application rollback compatible with the schema; restore only as a deliberate recovery action.

`/health` is liveness; `/ready` checks migration history against the local migration files, polling freshness and reminder-worker readiness. Run from the project directory with `prisma/migrations` present. This checks migration history and checksums, not arbitrary manual schema drift. Redis Compose configuration uses persistence and no eviction. A Redis outage degrades reminder readiness while the bot's task/note commands remain available. Stop with SIGINT/SIGTERM: polling and delivery cancel, queue work drains, then database connections close.

Only one polling consumer per bot is permitted. The advisory-lock connection is dedicated and never pooled; loss stops the loops and fails readiness. Do not run independent development/prod processes against the same bot. A process on a different database is outside this lock: operationally separate bot tokens are required.

Telegram startup reads (`getMe` and `getWebhookInfo`) retry transient HTTP failures up to three attempts with bounded backoff. Invalid tokens fail immediately. Safe diagnostics unwrap grammY/Node causes into codes such as `ECONNRESET`, `ENOTFOUND`, `EAI_AGAIN`, or `TELEGRAM_API_401`, without printing request URLs or provider payloads. Persistent network failures still require host connectivity repair; retries do not resolve a disconnected network.

Processing leases expire after 180 seconds without renewal; an active processor renews its own unexpired lease every 30 seconds. Delivery leases expire after 120 seconds. Input processing and ordinary replies retry at most five times with bounded exponential delays. Transient reminder-delivery failures continue retrying until success or expiry under the seven-day delivery-content policy; permanent errors mark the reminder FAILED. Model requests use at most two HTTP attempts, each separately reserved against the AI budget. PostgreSQL holds durable reminder state; Redis jobs are reconstructed on startup and every `REMINDER_RECONCILE_MS` (default five seconds). The integrated BullMQ worker creates durable delivery records; Telegram sends remain in the shared outbox loop.

Inspect counts and statuses without selecting message text:

```sql
SELECT status, count(*) FROM "TelegramUpdate" GROUP BY status;
SELECT status, count(*) FROM "OutboundMessage" GROUP BY status;
SELECT "errorCode", count(*) FROM "TelegramUpdate" WHERE status = 'FAILED' GROUP BY "errorCode";
SELECT period, provider, sum(amount) FROM "AiUsage" GROUP BY period, provider;
SELECT status, count(*) FROM "Reminder" GROUP BY status;
```

Do not blindly replay successful requests or reset the polling offset. After resolving a specific failed input's cause, an administrator may reset that exact FAILED row to PENDING with zero attempts and a current nextAttemptAt, provided retained text exists. The unique source key still protects task creation. Retrying an uncertain outbound send can deliver a second copy. These operations require deliberate operator action; no automatic destructive repair is exposed.

## Backups and restore drill

Before relying on the pilot daily, run this drill against native PostgreSQL. Target a daily backup and a 24-hour recovery point. Keep seven daily encrypted backups, rotate them, and store one encrypted copy off the workstation. Database volumes are not backups.

The dump excludes transient inbox/proposal/reply table data to preserve the seven-day content policy. Tasks and notes retain source keys. Reminder schedules remain in PostgreSQL: SCHEDULED records reconstruct queue jobs, and READY records without an outbound row are restored to SCHEDULED for safe reprocessing. SENT/CANCELLED records stay closed. Career alert notices include pending notification text and can reconstruct missing outbound rows; text is cleared on completion or after seven days, while minimal vacancy IDs remain for deduplication. An older backup can repeat an alert sent since that backup. A restore loses excluded unfinished inputs, clarifications and ordinary undelivered replies; inspect saved tasks and resend missing requests. State after the backup is also lost within the recovery-point window. External Telegram delivery ambiguity still applies to restored unacknowledged reminders and alerts.

```sh
umask 077
mkdir -p .backups
docker compose exec -T postgres sh -c '
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc \
    --exclude-table-data="public.\"TelegramUpdate\"" \
    --exclude-table-data="public.\"PendingAction\"" \
    --exclude-table-data="public.\"OutboundMessage\""
' > .backups/graffhq.dump
```

Encrypt the resulting dump using your chosen local encryption tool before off-device storage, then remove the plaintext copy once verified. The repository ignores `.backups/` and `*.dump`.

Restore into a **new isolated database**, never the active database:

```sh
docker compose exec postgres sh -c 'createdb -U "$POSTGRES_USER" graffhq_restore_check'
docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d graffhq_restore_check --no-owner --exit-on-error' < .backups/graffhq.dump
docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d graffhq_restore_check -c '\''SELECT count(*) FROM "Task";'\'''
```

Verify task counts, owners, dates and migration state against the backup manifest, then temporarily point a token-disabled application at the restored database and check `/ready`. Record date, duration and result. Keep the live application pointed at its original database. A future VPS release must rehearse the complete operational restore and add monitored backup jobs.

## Threat model

| Threat                           | Control / residual limit                                                                                                                                                                                              |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unauthorized Telegram access     | Sender allowlist, private chats, active owner checks before AI and domain operations. Telegram account security remains critical.                                                                                     |
| Model/source prompt injection    | Narrow strict tool schema, server-owned identity and source keys, one action, deterministic date policy, no shell/SQL/FS tools. Classification errors can still produce an unwanted owner task; evaluate live models. |
| Duplicate/replayed input         | Durable inbox, lease checks, unique task source key, per-owner transaction lock. Uncertain external sends may duplicate.                                                                                              |
| Stolen API keys                  | Local ignored `.env`, secret redaction, no tokens in prompts. Use least-privileged provider keys and rotate after exposure.                                                                                           |
| Accidental personal-data logging | Log request IDs and safe event codes; exception stack locations exclude original error messages and provider bodies. Rotate stdout logs at 30 days on the host.                                                       |
| Excessive AI spending            | Input/rate/output/timeout limits and monthly cost reservations. Provider price changes and shared-key activity require external controls.                                                                             |
| Data loss / workstation suspend  | Persistent PostgreSQL volume, documented backups and recovery; timing depends on host uptime.                                                                                                                         |
| Exposed services                 | Loopback host/ports by default. Use authenticated network boundaries and TLS before any remote interface.                                                                                                             |
| Compromised integration source   | Scoped read-only connections, destination checks, untrusted-content treatment and encrypted Google credentials limit exposure. External provider behavior still needs live verification.                              |

Retention cleanup runs at startup and hourly, including token-disabled mode. Seven-day retention can overrun by up to one cleanup interval while the app is running; downtime delays cleanup until the next startup. Database execution metadata is removed after 30 days; current-month cost accounting is preserved through month-end. Minimal update/source tombstones remain for replay protection. Operator deletion and backup expiry must accompany any future deletion UI.

## Release gates and monitoring

Before daily use: native PostgreSQL/Redis integration suite, valid migration deployment, real Telegram/provider smoke checks and backup restore drill. The native verifier uses a random test-only Redis prefix and reconstructs a delayed reminder after deleting that namespace. It never flushes Redis or sends a real Telegram message. Before a VPS: non-root application packaging, secret rotation, private database/Redis network, health monitoring, host log rotation, encrypted scheduled backups and alerts for terminal failures, stale polling and AI budgets.

Phase 1 provides structured logs and readiness, not an external alerting service. CI and operator checks must catch failures until production monitoring is introduced.
