# Search HeadHunter vacancies

> HH closed its job-seeker API on 2025-12-15, and public `GET /vacancies` returns 403 for unauthenticated requests. The `/jobs` command and daily API-based career alerts no longer work. Use HH Autosearch with [email alerts](HH_ALERTS.md) instead.

In your private GRAFF HQ Telegram chat, send:

```text
/jobs TypeScript developer
/jobs Odoo developer --page 2
/jobs Python developer --area all
/jobs backend developer --area 2759
```

With AI configured, a request such as “Find TypeScript developer jobs” can also invoke this search. The bot uses the terms you supplied and does not infer missing skills or other filters.

The search words are required. Each request asks HeadHunter for up to ten public vacancy results; it uses your saved area preference, or defaults to Uzbekistan (HeadHunter area ID `97`) if none is set. `--area all` removes the area filter. You can supply a different numeric area ID from [HeadHunter's area directory](https://api.hh.ru/areas) with `--area`, and request pages 1–20 with `--page`. An explicit `--area` overrides your saved preference. The numeric `2759` above is an example; check the directory before using it for a particular city.

Results show the source's title, employer, area, salary and publication time where available, with the vacancy link supplied by HeadHunter. Invalid or missing links are omitted; a blocked provider is reported as an error instead of an empty list. No full vacancy bodies, résumés or account credentials are requested. The bot cannot apply, change your profile or contact an employer.

## Set private preferences

After the pending database migrations are applied, you can set preferences explicitly in Telegram:

```text
/career
/career roles Backend Engineer, Odoo Developer
/career skills TypeScript, PostgreSQL
/career area 97
/career remote preferred
```

These settings are private to your GRAFF HQ user. Enter at most ten comma-separated roles and ten skills. To search every location by default, use `/career area all`; use `/career remote any` to remove the remote preference. Use `/career clear roles`, `/career clear skills`, `/career clear area`, `/career clear remote`, or `/career clear all` to reset individual settings.

When roles, skills or a remote preference are set, GRAFF HQ sorts **the current page only** by simple literal matches and explains each result. It compares the desired roles to the vacancy title, skills to the title and short search preview, and remote preference to HeadHunter's remote schedule field. A phrase that does not appear in the preview is not proof that you are unqualified or that a vacancy is unsuitable. This is deterministic keyword matching, not an AI assessment or a ranking of all available vacancies. Your roles and skills stay on your laptop; the search terms and area used for each `/jobs` request are sent to HeadHunter.

HeadHunter requires a client identity header; GRAFF HQ sends `GRAFF-HQ/0.3` by default. To provide a contact address, add or change this line in your private `.env` and restart the bot:

```dotenv
HH_USER_AGENT='GRAFF-HQ/0.3 (your-email@example.com)'
```

Replace the example email with your own. Use a real contact address: HeadHunter rejects placeholder domains such as `example.com` with `bad_user_agent`, and a bare app name without a contact address can return HTTP 403. Search sends the words and chosen area to HeadHunter. HeadHunter may reject an unauthenticated request, require verification, impose limits, or be unavailable. GRAFF HQ reports that result and does not try to bypass access controls. A generic test request from the development environment received HTTP 403 on 2026-10-27; access from your laptop remains unverified.

This is the first read-only career step. Semantic AI matching, alerts, drafts and approved account actions remain future work. References: [official HeadHunter vacancy API documentation](https://github.com/hhru/api/blob/master/docs/vacancies.md), [official error reference](https://github.com/hhru/api/blob/master/docs/errors.md), and [the Uzbekistan area record](https://api.hh.ru/areas/97).
