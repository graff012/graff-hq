# HeadHunter job alerts from email

HH closed its job-seeker API on 2025-12-15, and public vacancy search now requires an approved employer application. GRAFF HQ therefore does **not** call HH. It uses HH's own **Autosearch** notifications: HH finds the vacancies, emails them to you, and GRAFF HQ turns those emails into Telegram digests and reminders.

## 1. Create the HH Autosearch

In your HH account:

1. Open **Поиск**.
2. Set the filters you actually want: keywords, city/area, salary, experience, schedule, remote.
3. Click **Сохранить поиск**.
4. Choose **на почту** (email) and enable notifications for this search.

HH will send new matching vacancies to the email address on your HH account. This is the official replacement for the closed API.

The HH Telegram bot `@hh_rabota_bot` can do the same search and send alerts to Telegram, but another Telegram bot cannot read those messages automatically. Use email for GRAFF HQ.

## 2. Add Gmail read access

GRAFF HQ already connects to Gmail with headers-only permission. Reading vacancy links inside HH emails needs `gmail.readonly`:

1. Open [Google Cloud Console](https://console.cloud.google.com/) → your `GRAFF HQ` project.
2. **Google Auth platform → Data Access → Add or remove scopes**.
3. Add:

```text
https://www.googleapis.com/auth/gmail.readonly
```

4. Save, then run:

```sh
cd ~/CODE/graff-hq
pnpm google:connect
```

5. Sign in as the test user and grant **Gmail read** and **Calendar**. Complete it within three minutes.

The token is broader than the metadata scope: it can read your mailbox. GRAFF HQ queries only `from:(hh.ru)` and stores only vacancy links and titles, never email bodies. Keep that limitation in mind before granting it.

Testing-mode Google apps expire refresh tokens after about seven days; rerun `pnpm google:connect` when reads start failing.

## 3. Configure and restart

```dotenv
HH_ALERTS_ENABLED=true
HH_ALERT_QUERY=from:(hh.ru OR hh.uz) newer_than:2d
HH_ALERT_INTERVAL_MS=900000
HH_ALERT_MAX_RESULTS=10
```

`HH_ALERT_QUERY` is a Gmail search. `newer_than:2d` avoids reprocessing old mail; processed Gmail IDs are stored so a message is parsed once.

```sh
docker compose up -d --wait
pnpm build
pnpm start
```

## 4. Use it

```text
/hhalerts            recent stored HH vacancies
/hhfind <text>       filter stored HH vacancies by title or ID
/hhalerts scan       check HH alert emails now
/hhalerts status     setup and last-found status
```

`/hhfind` searches only vacancies HH has already emailed. It cannot query HH live; HH’s job-seeker API is closed and scraping is not used.

### Forward from the HH Telegram bot

You can also use HH’s official `@hh_rabota_bot` for live search, then forward a result message to GRAFF HQ. GRAFF HQ accepts forwarded messages **only from `@hh_rabota_bot`**, extracts `/vacancy/<id>` links, stores them, and skips duplicates. No Gmail access is required for this path.

```text
Forward an @hh_rabota_bot message → GRAFF HQ replies with saved links
/hhfind <text>                     → filter them
```

This is a manual bridge, not automatic monitoring. Other bot forwards are rejected.

The scheduler checks every `HH_ALERT_INTERVAL_MS` (default 15 minutes) and queues one Telegram digest per batch of new vacancies. A digest contains up to eight vacancies with links.

Track and act on a vacancy:

```text
/jobsave https://hh.ru/vacancy/123 Backend role
/draft Backend Engineer | Acme | TypeScript, PostgreSQL | Built microservices
```

## 5. Boundaries

| Capability                           | Status                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| HH searches vacancies                | Yes, through HH Autosearch                                                                             |
| Notify you in Telegram               | Yes, from HH alert emails                                                                              |
| Deduplicate vacancies                | Yes, by HH vacancy ID                                                                                  |
| Draft a cover letter                 | Yes, `/draft`                                                                                          |
| Track application status             | Yes, `/jobsave`, `/joblist`, `/jobstatus`                                                              |
| Apply automatically                  | No; HH has no job-seeker API. Use the HH site/app or HH's own auto-response if your account offers it. |
| Read another Telegram bot's messages | No; Telegram bots cannot read other bots' chats                                                        |
| Scrape HH or drive your browser      | Not implemented; HH's terms prohibit simulation and parsing                                            |

## 6. Troubleshooting

- **`Gmail read access is not authorized`** — re-run `pnpm google:connect` after adding the scope; restart the bot.
- **No new vacancies** — check that the HH Autosearch is set to email, and that the sender matches `hh.ru`. Run `/hhalerts status`.
- **HH email has no vacancy links** — some HH templates only link to the search page. The parser ignores messages without individual `/vacancy/<id>` links.
- **Digest not delivered** — check `/hhalerts`, then the outbox/readiness logs. The digest is queued, not sent synchronously.
- **Google token expired** — testing-mode tokens expire after about seven days; rerun the helper.

## 7. Why not the HH API?

HH discontinued job-seeker API support on 2025-12-15. As of April 2026, `GET /vacancies` returns `403` for unauthenticated requests, and `dev.hh.ru` only accepts employer applications. No API key, token, or login can restore the old applicant API. Email alerts are HH's intended remaining channel.
