# Confirm a task and note together

Use a plan when you want to create a task and save a note as one operation. Send this in your private Telegram chat:

```text
/plan Check the Polychemicals report | Idea: automate the monthly report
```

The bot displays the task and note exactly as it intends to save them, along with a unique confirmation command. Review both, then send the displayed `/confirmplan <plan-ID>` command to create them. Send `/cancel` to discard the plan. A plan expires after 24 hours.

With AI configured, you can also request a task and note in one text or voice message. The model must use task and note phrases from your message, and the same review and confirmation step applies. Recognition depends on the model; use `/plan` if it cannot identify the two parts.

The text before the first `|` is the task title; everything after it is the note. A task created by this plan has **no due date**; date words in the title are saved literally. The note's title is derived from its first line, and its content is the note text you supplied. The bot saves both in one database transaction; if either write fails, neither is committed.

The plan is private to your authorized account. An existing pending clarification or plan must be finished or cancelled before creating another. Confirming a different or expired ID does not create anything. Forwarded content is not processed as a command. Telegram delivery can still repeat a reply after an uncertain network failure, but a repeated confirmation does not create another task or note.
