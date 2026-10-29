# X Search with Grok

X Search is optional and **off by default**. When configured, `/xsearch <topic>` sends that topic to xAI and returns up to ten X post links that the provider cited. It runs only on the explicit command, never automatically or on a schedule. It is private to the configured work owner. The first version returns links, not a summary or an assertion that the cited posts are true.

## Set up later, when you are ready

1. Check xAI API access, current pricing, and the spend controls available for your account. Create an xAI API key in your own account; keep it private.
2. Open `~/CODE/graff-hq/.env` on your laptop and add or edit:

   ```dotenv
   XAI_SEARCH_ENABLED=true
   XAI_API_KEY=your-xai-api-key
   XAI_SEARCH_RESERVE_USD=1
   ```

   Replace the key locally. The reservation must be from 1 to 10 USD and fit within your remaining application monthly AI budget. The example is a **reservation**, not a fixed price or a guaranteed spending cap. Keep the key out of chat and screenshots.

3. Restart GRAFF HQ and send `/xsearch AI agents` in your private Telegram chat. The first request is billable; the topic is sent to xAI. If the provider returns no verifiable X post citations, the bot will say so.
4. To disable X Search, set `XAI_SEARCH_ENABLED=false` and restart. Queued search replies are blocked if the feature is disabled or the work owner changes before delivery.

Each request reserves a budget estimate in PostgreSQL before contacting xAI. The reported actual charge is recorded afterward, rounded up to the ledger's precision. If the outcome or usage is unknown, the reservation remains charged conservatively. Reprocessing the same Telegram request cannot trigger another paid X search; to try again, send a new request.

**Actual provider charges can exceed the reservation and even the remaining application budget.** xAI charges for fetched posts and profiles as well as model use; its turn and output limits do not provide a hard total-price ceiling. Configure any available provider-side spending controls separately. The fixed request has a seven-day window, one agent turn, disabled image/video analysis, bounded response size and a timeout. See [xAI X Search](https://docs.x.ai/developers/tools/x-search), [citations](https://docs.x.ai/developers/tools/citations), and [cost tracking](https://docs.x.ai/developers/cost-tracking).

Only X post URLs appearing in both the provider's citation list and a valid inline citation are returned. A provider citation does not prove that a post is accurate or that it supports any particular claim. The adapter, accounting and owner boundaries have automated tests with mocked responses; real xAI access, pricing and results have not been verified on your account.
