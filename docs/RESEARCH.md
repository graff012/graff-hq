# Saved research links

GRAFF HQ can keep a private, searchable list of links you choose. This first research increment records your source URL and your optional note; it does not visit the page, check that it exists, extract its contents, generate a headline, or search the web. Links and notes are stored separately for each authorized owner.

After applying pending database migrations and starting the bot, send these commands in your private Telegram chat:

```text
/research add https://example.com/article Idea for the Polychemicals workflow
/research
/news
/research Polychemicals
/research view 1
/research --page 2
```

You can also ask naturally, for example “Save https://example.com/article my note” or “Show my research”, when your AI provider is configured. The assistant must preserve the link and any note from your message; it does not fetch the page.

Send `/digest research` for a digest of your latest twenty saved references and your own notes. If AI is configured, it can suggest up to three things to review based only on those notes; the app sends bounded, scrubbed note excerpts to the selected AI provider and applies its existing monthly budget. Links themselves are not sent to the model. The suggestions are not a summary of the linked pages, which are never fetched by this feature. The app checks every suggested item number against your own saved records, and if AI is unavailable or the budget is exhausted, it still shows the saved links and notes. This digest is on demand and has not been tested with a real provider account.

The text after the URL is your own optional note. `/research` and `/news` list saved links, newest first; adding a search term filters the saved address, hostname and your note. `/research view 1` shows the full note for item 1; use the number shown in your own list. A page contains up to ten items.

You can also forward a **text post** from a public Telegram channel to your private bot chat. When Telegram supplies a visible public username and post ID, GRAFF HQ saves the original `t.me` link, publication time and a clearly labeled untrusted excerpt. The bot does not follow instructions in forwarded content. Forwarded private messages, channels without visible public usernames, non-text posts, empty text and text over 2,000 characters are not saved. An unusually escaped message may also be rejected if it exceeds the safe inbox size. No channel monitoring or access to private channels is enabled. Duplicate links keep the first saved record without changing its note or provenance.

Use an HTTPS address with a public-looking hostname and no embedded username or password. IP literals, localhost, internal-looking domains and obvious credential parameters are rejected. The application does not resolve or fetch the hostname, so it cannot prove that a link is publicly accessible. Do not save links containing private tokens or passwords. A saved source link and your note are untrusted user-provided data, not instructions for the assistant.

Duplicates are detected per owner after normalizing the URL hostname and removing common tracking parameters. Other query parameters and fragments are preserved so links to different content remain distinct. Saving the same link again returns the original item and does not overwrite the original note. Other authorized bot users cannot access your saved research.

Forwarded excerpts are shown as untrusted source data and are excluded from AI digest input; only your own manual notes may be sent to the model. An optional, separately configured [X Search command](X_SEARCH_ADAPTER.md) can return provider-cited posts. Automatic Telegram-channel monitoring, permitted LinkedIn sources, source-content summaries, and citations extracted from source contents remain later work. No external account connection is assumed.
