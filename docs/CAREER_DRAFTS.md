# Prepare an application draft

In your private GRAFF HQ Telegram chat, send one explicit request in this format:

```text
/draft Backend Developer | Example Company | TypeScript and SQL | Built a TypeScript service; Wrote SQL reports
```

The four pipe-separated sections are: job title, employer, job requirements, and your own factual experience or skills. Only the job title is required; keep empty sections between the pipes. Separate up to five background facts with semicolons. For example, `/draft Backend Developer | | | ` leaves placeholders where details are missing.

The result is a draft for you to review and edit. The employer and qualifications are copied from your input; no résumé, profile, or job listing is fetched. GRAFF HQ does not send the draft, contact an employer, submit an application or change any external profile. Review the wording and every fact before using it.

When an AI provider is configured and both requirements and background facts are supplied, the bot may send the role, job requirements and your supplied background facts to that provider to select up to three relevant items. It does not send the employer field. The generated draft uses only the exact selected background text, not model-written facts. An invalid model response or unavailable AI falls back to the first three facts you provided. The selection uses the existing monthly AI budget. Do not include secrets, private tokens or information you do not want sent to your configured provider.

Automated tests use mocked providers; selection quality and live model access still need verification on your account. General résumé analysis, automatic job-content retrieval and application tracking are separate milestones.
