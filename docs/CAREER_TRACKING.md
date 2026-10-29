# Track vacancies privately

Save a HeadHunter vacancy link and an optional note in your private Telegram chat:

```text
/jobsave https://hh.uz/vacancy/12345 Backend role to review
/joblist
/jobstatus 1 reviewed
/jobstatus 1 applied
/joblist applied
```

Use the actual link and the number returned by your bot. States are `saved`, `reviewed`, `ignored` and `applied`; `/joblist` accepts a state or `all` and an optional page number. The note is your own text, and GRAFF HQ does not fetch the vacancy while saving it. Duplicate vacancy IDs are stored once per owner and do not overwrite your note.

Marking a job `applied` is **your own record**. It does not send an application, message an employer or update an external profile. Do not enter credentials or information you do not want kept in your personal database. Apply pending migrations and restart the bot before using this feature. Native PostgreSQL and live Telegram behavior still need host verification.
