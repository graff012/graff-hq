# Recurring reminders

Recurring reminders use the same private Telegram destination and delivery queue as one-off reminders. Apply the pending database migrations before starting the updated bot:

```sh
pnpm db:deploy
pnpm build
pnpm start
```

In your private bot chat, try:

```text
/remind every day 09:00 Review today's priorities
/remind every monday 9am Check the Polychemicals report
/reminders
/cancelreminder 1
```

Use the actual reminder number shown by `/reminders`. Schedules support every day or a named weekday at an explicit 24-hour time (`09:00`) or am/pm time (`9am`). Monthly schedules, weekday-only schedules and custom intervals are not supported yet. Natural-language creation also depends on the configured AI provider correctly preserving the schedule. The deterministic `/remind` commands work without AI.

The saved schedule uses your timezone. The next occurrence is calculated in calendar days, preserving the requested local time when clocks change. If a local time does not exist during a daylight-saving transition, Luxon shifts that occurrence forward through the gap; later occurrences return to the requested clock time. During a repeated local hour, the schedule produces one occurrence for that calendar day.

The laptop, app and Redis need to be running for timely delivery. After downtime the bot can deliver the oldest pending occurrence late, then schedules the next future occurrence; it does not send a backlog of every missed day. The saved schedule is in PostgreSQL and Redis jobs are reconstructed after queue loss. Each occurrence has its own durable delivery record. A temporary delivery failure retries; a permanent delivery failure stops the series and shows it as failed in `/reminders`.

Cancellation stops future occurrences and any occurrence still waiting to send. If delivery has already started, the current Telegram message may still arrive; failed or abandoned attempts are not retried after cancellation. A network interruption after Telegram accepts a message can result in a duplicate, as with any Telegram delivery.

Database backups omit transient outbound messages. A restored reminder marked ready without a pending delivery is returned to scheduling and its pending occurrence can be rebuilt, so restoring an older backup can repeat an already delivered occurrence. Test restores and delivery against the actual deployment before relying on them.
