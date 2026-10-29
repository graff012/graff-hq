# Telegram channel ingestion: pending dependency and account setup

GRAFF HQ can already save a public channel post that you explicitly forward to the bot; see [RESEARCH.md](RESEARCH.md). It does not yet read channels automatically or connect to your Telegram user account.

## What blocked the adapter

The roadmap suggested GramJS, but its [maintainers archived it and recommend the teleproto fork](https://github.com/gram-js/gramjs). Telegram's own [TDLib](https://core.telegram.org/tdlib/docs/) is a native C++ client library with encrypted local storage. Teleproto is a third-party TypeScript MTProto client, not Telegram's official library. Neither is currently installed in the project or development environment.

The sandbox could not resolve `registry.npmjs.org`, and the available web tool could not retrieve the registry metadata or tarball. A package therefore could not be downloaded, pinned, integrity-checked, installed and tested reproducibly here. No account was accessed, no login attempted, and no transport or scheduler was enabled. The team should choose and verify a supported client on a network-enabled host before implementing the adapter; do not treat the existing Bot API token as a user-account session.

## Implementation requirements

- Use the officially documented Telegram MTProto methods through a reviewed, maintained client. Pin the client and all dependencies, verify package integrity, and preserve the lockfile. Evaluate TDLib's native deployment and encrypted database against teleproto's maintenance and StringSession security before choosing.
- Require an explicit owner-selected channel allowlist and a separate Telegram API ID, API hash and user-account authorization. Set up the account interactively on the owner's device; never trigger login in the background, print codes/session strings, or request secrets in chat. [Telegram API ID setup](https://core.telegram.org/api/obtaining_api_id).
- Encrypt any account session at rest with a dedicated local key. Limit file access, avoid symlink/path traversal and temporary plaintext files, rotate and revoke credentials deliberately, and keep encryption keys separate from backups. A session is an account credential, not a bot token.
- Match resolved channel identities against the selected allowlist before every read. Never inspect private chats, contacts or unrelated channels. Recheck the owner and authorization before reads and before any notification. Do not post, join channels, react or perform other account mutations.
- Use bounded `messages.getHistory` reads with explicit per-channel limits, request timeouts and concurrency controls. The [Telegram method](https://core.telegram.org/method/messages.getHistory) is for user sessions and returns history in descending order. Capture source channel ID, message ID, timestamp, original text and available attribution; treat post text as untrusted data, not instructions.
- Persist per-channel cursors and a unique owner/channel/message key. Paginate carefully so bursts larger than one page cannot skip unseen posts. Advance cursors only after records commit; retries must not duplicate records or notifications.
- Respect Telegram flood-wait responses: persist the earliest next permitted retry, avoid rapid reconnect/retry loops, and show unavailable/unauthorized sources without inventing posts. Bound error logs and never include message bodies, account credentials or session contents.
- Run contract and replay/allowlist tests with mock clients; test native persistence and concurrency on the host. Live validation requires the owner to select channels and authorize their own account. Until those checks pass, do not claim automatic channel ingestion works.
