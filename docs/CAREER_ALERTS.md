# Optional job alerts

> HH closed its job-seeker API on 2025-12-15, and public `GET /vacancies` returns 403 for unauthenticated requests. API-based `/career alerts` polling is disabled (running `/career alerts off` still cancels any legacy local setting). Use HH Autosearch with [email alerts](HH_ALERTS.md) (`/hhalerts`, `/hhfind`, or forwarding `@hh_rabota_bot`) instead.

Alerts are off until you turn them on. They search HeadHunter using the words you choose and the area in `/career` (Uzbekistan by default). They never apply for jobs, contact employers or change a profile. No LLM request is needed.

In your private bot chat:

```text
/career alerts on TypeScript developer
/career alerts
/career alerts off
```

The first successful check records the current first page as a baseline and does not send those older results. Afterward, the app checks up to ten latest results about once every 24 hours while the laptop, app and network are available. A vacancy already recorded for your account is not alerted again, even if you switch the search query. The source page and your configured area limit what can be found; the system may miss vacancies beyond the first page or items that appear and disappear between checks.

The user's query and selected geographic area are sent to HeadHunter. Titles, salaries and links come from the provider; no eligibility assessment is inferred. Alerts share HeadHunter's access restrictions and rate limits with `/jobs`. If a scan fails, `/career alerts` shows a safe error code and the app retries no sooner than one hour later. A generic search in the development environment received HTTP 403; live account/network access on your laptop remains unverified.

PostgreSQL stores alert settings, a durable per-vacancy deduplication record and pending notification intent. After a crash or an outbox-free backup restore, a missing delivery can be reconstructed from a pending notice. Restoring an older backup taken before delivery can repeat a notice, and an ambiguous Telegram network failure can duplicate a send. Turning alerts off stops future checks and pending deliveries; an already-started send may still arrive. Alert notification text is retained for at most seven days; minimal IDs remain for deduplication. The first page and the 24-hour schedule are deliberately bounded and are not a guarantee of real-time notification.

The additive career alert migration must be applied before using this feature. Native PostgreSQL/Redis, live Telegram delivery and real provider access must still be verified on the host.
