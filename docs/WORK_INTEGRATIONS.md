# Connect your work to GRAFF HQ on your laptop

This guide is for your existing installation at `/home/graff/CODE/graff-hq`. It connects your local Git projects, GitHub, Polychemicals/Odoo, Gmail and Google Calendar. You can set them up one at a time; the rest of the bot will keep working.

Your GRAFF HQ repository is already selected as a local source. GitHub, Odoo and Google still need your account information and authorization. The connections currently **read limited information**. They cannot send emails, change calendar events, edit Odoo records or modify repositories.

## Before you begin

You will use two places:

- Your **laptop terminal** for commands and editing configuration.
- Your private **GRAFF HQ Telegram chat** for commands such as `/work local`.

Your settings are in `/home/graff/CODE/graff-hq/.env`. This file already contains your bot and database settings. **Do not replace it with `.env.example`, delete its existing contents, or send it to anyone.** Keep API keys, tokens, passwords, and Google client secrets out of chat and screenshots.

To edit it, run:

```sh
cd ~/CODE/graff-hq
nvim .env
```

In Neovim, move to the line you want to change, press `i` to edit, then press `Esc`, type `:wq`, and press Enter to save and exit. If a setting from this guide is missing, add it on a new line at the end. If it already exists, edit that line instead of adding a second copy. Replace example values with your own; never type the example placeholder as a real credential.

When a step says **restart the bot**, go to the terminal running `pnpm start`, press `Ctrl+C`, then run:

```sh
cd ~/CODE/graff-hq
docker compose up -d --wait
pnpm build
pnpm start
```

Leave that terminal open. Run only one bot process for the token. If this is your first start after updating to the current version, run `pnpm db:deploy` once after `docker compose up -d --wait` and before `pnpm build`; this applies pending database migrations.

## 1. Check your existing local connection

1. Start or restart the bot using the commands above.
2. In your private Telegram chat, send `/connections`. Local should say `configured (access checked when read)`.
3. Send `/work local`. You should see information about `graff-hq`: its branch, change counts, and recent commit subjects when available. An empty repository may have no commits yet.

The configured path is:

```dotenv
WORK_LOCAL_REPOS='["/home/graff/CODE/graff-hq"]'
```

To add another project, find its **Git repository root**. In a terminal, replace the example path below with your project folder and run:

```sh
git -C /absolute/path/to/your/project rev-parse --show-toplevel
```

Copy the path printed by Git. Edit the existing `WORK_LOCAL_REPOS` line in `.env` and add that root inside the JSON array. For example:

```dotenv
WORK_LOCAL_REPOS='["/home/graff/CODE/graff-hq","/home/graff/CODE/Projects/your-project"]'
```

Use the actual path, include at most ten repositories, and keep the JSON double quotes, commas and outer single quotes. Restart the bot and send `/work local` again. Only paths you list are read. This source reads Git status, branch and up to three commit subjects; it does not read project files or fetch from GitHub.

## 2. Connect GitHub

First identify the repositories you want. For a GitHub URL such as `https://github.com/OWNER/REPOSITORY`, its identifier is `OWNER/REPOSITORY` without `.git`. You can list at most ten. The token must have access to each selected repository.

1. Open [GitHub's fine-grained token page](https://github.com/settings/personal-access-tokens) and choose **Generate new token**. If needed, sign in first.
2. Name it `GRAFF HQ`, choose an expiration, and select the **Resource owner** that owns the repositories.
3. Under **Repository access**, choose **Only select repositories** and select the repositories you want GRAFF HQ to read.
4. Under **Repository permissions**, set **Issues** to **Read-only**. GitHub's issues endpoint also returns pull requests; you may additionally select **Pull requests: Read-only**. Leave write permissions off.
5. Generate the token and copy it. An organization may require an administrator to approve it before private repositories are accessible.
6. Open `.env` in your laptop terminal and add or update these lines:

   ```dotenv
   GITHUB_TOKEN=your-token-goes-here
   GITHUB_REPOSITORIES='["your-github-username/your-repository"]'
   GITHUB_USERNAME=
   ```

   Replace the token and repository example with your actual values. For multiple repositories, use for example `'["owner/first-repo","owner/second-repo"]'`. Leave `GITHUB_USERNAME` empty to see open issues and pull requests regardless of assignee; set it to your GitHub username to filter for items assigned to you.

7. Save `.env`, restart the bot, and send `/work github` in Telegram. Then try `/briefing github`.

One fine-grained token is scoped to one resource owner for private repositories. The current GRAFF HQ configuration accepts **one GitHub token**, so private repositories belonging to different owners may require a future connector change. The current view returns up to five recently updated open issues or pull requests per selected repository; an empty list can simply mean there are no matching open items. See [GitHub's token instructions](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens).

## 3. Connect Polychemicals / Odoo

You need the Odoo **base URL**, **database name**, **version**, **numeric user ID** and an **API key**. If you do not know these, ask your Odoo administrator; you can send the nonsecret URL, database name, version and user ID to your coding assistant for help. Keep the API key in `.env` only.

1. Open the Polychemicals Odoo site. Copy the base address from your browser, for example `https://odoo.example.com`, without `/web`, a query string or a `#` fragment. Use HTTPS for a remote server; plain HTTP is accepted only for `localhost` or `127.0.0.1`.
2. Find the **database name** and **Odoo version** from your administrator or deployment settings. The database name is not necessarily the company name. For an Odoo 19 server that exposes it, visiting `<base URL>/web/version` can show the version.
3. Find your numeric **Odoo user ID**. If you have permission, activate developer mode, open **Settings → Users & Companies → Users**, and open your user record. Depending on the Odoo version, the record ID may appear as `id=` in the URL or in the developer tools' metadata. Otherwise ask your administrator for the `res.users` ID. Do not use a partner/contact ID.
4. In Odoo, open your profile **Preferences → Account Security → New API Key** (wording can vary by version). Name the key `GRAFF HQ`, choose its duration if asked, and copy it when shown. The key inherits the permissions of that Odoo user. If you cannot create a key or access the API, ask the administrator. [Odoo's API key instructions](https://www.odoo.com/documentation/19.0/developer/reference/external_api.html).
5. Edit `.env` and add or update these lines with your actual values:

   ```dotenv
   ODOO_URL=https://your-odoo-server.example
   ODOO_DATABASE=your_database_name
   ODOO_USER_ID=123
   ODOO_API_KEY=your-api-key-goes-here
   ODOO_API=json2
   ODOO_ASSIGNEE_ID=0
   ```

   Use `ODOO_API=json2` for a compatible Odoo 19+ JSON-2 server. For an older deployment with the legacy `execute_kw` JSON-RPC API, use `ODOO_API=jsonrpc`. The numeric `ODOO_USER_ID` must belong to the account that created the key. Leave `ODOO_ASSIGNEE_ID=0` to read that user's assigned work. If an administrator creates a separate API account for you, set `ODOO_ASSIGNEE_ID` to **your own** numeric Odoo user ID, and `ODOO_USER_ID` to the API account's ID; the API account must have permission to read your records.

6. Save `.env`, restart the bot, and send `/work odoo`. If it works, try `/briefing odoo`.

The initial connector reads assigned project tasks and activities only. A partial result can mean the Project app is absent or the API account lacks permission for one of those models. Access depends on your Odoo deployment, subscription and record rules; a valid key alone does not guarantee access. Keys expire according to the duration selected in Odoo and must be replaced when they expire.

### Multiple Odoo instances

If you work in more than one Odoo database or server, set one JSON array instead of the single keys:

```dotenv
ODOO_INSTANCES='[{"name":"Polychemicals","url":"https://polychemicals.example","database":"polychemicals","userId":123,"apiKey":"key-one","api":"json2","assigneeId":0},{"name":"Second company","url":"https://odoo.example","database":"second","userId":45,"apiKey":"key-two","api":"jsonrpc"}]'
```

- Up to five instances. Names must be unique and appear in multi-instance results.
- Each entry takes `name`, `url`, `database`, `userId`, `apiKey`, optional `api` (`json2` or `jsonrpc`, default `json2`) and optional `assigneeId`.
- When `ODOO_INSTANCES` is non-empty, the single `ODOO_URL`, `ODOO_DATABASE`, `ODOO_USER_ID`, `ODOO_API_KEY`, `ODOO_API` and `ODOO_ASSIGNEE_ID` settings are ignored.
- Keep the array on one line, with single quotes around the JSON and double quotes inside. Keys stay in `.env`.
- `/work odoo` merges assigned tasks and activities from every instance. If one instance fails, the combined result is `partial` and names the affected instance.
- `/connections` reports how many Odoo instances are configured.

## 4. Connect Gmail and Google Calendar

This requires creating your own Google Cloud project and authorizing your account in a browser. The helper runs on your laptop and connects one Google account. If you use a company Google Workspace account, an administrator may need to allow the application or scopes.

### Create the Google Cloud project

1. Open [Google Cloud Console](https://console.cloud.google.com/) and sign in to the Google account you want to connect.
2. Use the project selector at the top to create a project named `GRAFF HQ`, then select it. If you already made a suitable project, select that instead.
3. Open **APIs & Services → Library**, search for **Gmail API**, open it and click **Enable**. Return to the library, search for **Google Calendar API**, and enable it too. Confirm you are still in the `GRAFF HQ` project.

### Set up consent and create a desktop client

4. Open **Google Auth platform**. If prompted, click **Get started**. Enter `GRAFF HQ` as the app name, choose your support email, select **External** for a personal Google account, enter your contact email, and complete the setup. If this is a Workspace-only application, an administrator may instead permit **Internal**.
5. For an External app in **Testing**, open **Audience → Test users → Add users**, add the same Google email you will connect, and save. Keep the app in Testing for this personal laptop setup; you do not need to publish it just to test with an added test user.
6. Open **Data Access → Add or Remove Scopes** and add the two scopes below. If they are not listed, use the option to manually add scope URLs if available, then save:

   ```text
   https://www.googleapis.com/auth/gmail.metadata
   https://www.googleapis.com/auth/calendar.events.readonly
   ```

7. Open **Google Auth platform → Clients → Create client**. Select **Desktop app**, name it `GRAFF HQ laptop`, and click **Create**. Copy the **Client ID** and **Client secret** from the resulting client details. If needed, download the JSON from the client page and find `client_id` and `client_secret` in it; keep that file private.
8. Edit `.env` and add or update:

   ```dotenv
   GOOGLE_CLIENT_ID=your-client-id
   GOOGLE_CLIENT_SECRET=your-client-secret
   GOOGLE_CREDENTIALS_PATH=data/credentials/google.json
   GOOGLE_CALENDAR_ID=primary
   ```

   Replace the first two values with the actual client details. `primary` selects the connected account's primary calendar. Leave any existing `GOOGLE_TOKEN_KEY` untouched; the helper creates it when missing.

### Sign in and verify

9. Save `.env`. In a laptop terminal, run:

   ```sh
   cd ~/CODE/graff-hq
   pnpm google:connect
   ```

10. A browser should open; if it does not, open the URL printed in the terminal yourself. Sign in with the test-user account you added, and grant the requested Gmail and Calendar access. Complete the sign-in within three minutes. For an unverified personal test app Google may show a warning; continue only if the displayed app is the `GRAFF HQ` project you created. Do not share the authorization URL or callback URL.
11. Look for `Google access saved privately` in the terminal, with Gmail and Calendar both marked `granted`. If only one is granted, repeat the sign-in and grant both.
12. Restart the bot, then send `/connections`, `/work gmail`, and `/work calendar` in Telegram. An empty result can mean you have no unread inbox messages or upcoming primary-calendar events in the covered period.

Gmail reads up to ten unread inbox messages' sender, subject and date, without message bodies or attachments. Calendar reads up to twenty events from today through the next seven days, without descriptions or attendee lists. Google may let you grant only one scope, in which case the other source stays setup-needed. Testing-mode refresh tokens for these scopes can expire after seven days; if access expires, run `pnpm google:connect` again and restart. The helper encrypts the refresh credential in `data/credentials/google.json` and stores its encryption key in `.env`; keep both private. [Google consent setup](https://developers.google.com/workspace/guides/configure-oauth-consent), [desktop client setup](https://developers.google.com/workspace/guides/create-credentials), [token expiration](https://developers.google.com/identity/protocols/oauth2#expiration).

## 5. Use all connected sources

In Telegram, try these after configuring the sources you want:

```text
/connections
/work
/briefing
What should I focus on at work today?
```

`/connections` checks whether settings exist; **configured does not prove the provider accepted them**. `/work` actually tries to read the sources and shows their status and records. `/briefing` adds AI suggestions from the available records and your saved tasks and reminders. You can use a source name with `/work` or `/briefing`: `local`, `github`, `odoo`, `gmail`, `calendar`, or `all`.

The bot may send the selected source metadata, your request, and relevant tasks/reminders to your configured AI provider to create a briefing. Private notes are not automatically included. Suggestions can be wrong, so check the linked source before acting. The application uses its configured monthly AI budget; if AI is unavailable, the bot can show a factual snapshot without AI suggestions.

## If something does not work

- **Bot does not start:** Check the terminal error. Make sure Docker is running (`docker info`) and start containers with `docker compose up -d --wait`. If an error appeared after editing `.env`, check quotes, commas, numeric IDs, and that every setting appears only once. Share only the error text after removing credentials.
- **Source says setup needed:** Recheck the relevant `.env` settings, save the file and restart the bot. For Google, also complete `pnpm google:connect`. With multiple allowed Telegram users, `WORK_OWNER_TELEGRAM_ID` must identify the intended owner; one allowed user is selected automatically.
- **Configured but the read fails:** Check network access and the account's permissions. For GitHub, check repository spelling, token expiry and organization approval. For Odoo, check URL, database, API mode, IDs, key and model access. For Google, check API enablement, test-user access, consent and Workspace restrictions.
- **Google helper reports `GOOGLE_CLIENT_CREDENTIALS_REQUIRED`:** Enter both Google client settings in `.env` and run the helper again.
- **Google helper reports `GOOGLE_SIGN_IN_TIMEOUT`:** Run it again and complete the browser flow within three minutes.
- **Google shows “Something went wrong” (`accounts.google.com/info/unknownerror`) after approving:** This is a Google testing-app session bug, not a credential error. Run the helper again and open its new URL in a private/incognito window (or sign out of Google first), then sign in with the test user during the flow. A different browser may also work.
- **Google says access denied or app is unverified:** Check the selected Cloud project, the two enabled APIs, the OAuth audience, test-user email and consent scopes. A Workspace administrator may need to approve access.
- **Changes do not appear immediately:** Source results are cached for 60 seconds by default; wait a minute and retry.

If you need help, share the source name, the step you reached and the bot's response or a sanitized error. Never paste `.env`, a token, an API key, a Google client secret, or authorization URLs into chat.

## Optional daily briefings

Scheduled briefings are off by default. To turn them on later, edit `.env` and add or change **one** of these lines:

```dotenv
SCHEDULED_BRIEFINGS=morning
```

`morning` schedules one briefing at 08:00 in your saved GRAFF HQ timezone. Set it to `both` to also schedule one at 19:00, or `off` to disable both. Save and restart the bot. The bot needs a registered, active work owner, the laptop running, a network connection and Telegram available. It can use the sources you have configured and your saved tasks and reminders; external sources still require their own setup. The briefing also lists up to three of your most recent saved research links without fetching their pages or sending those links to AI.

If the laptop starts less than two hours after a scheduled time, the briefing can still be prepared. Older missed briefings are skipped, and an already queued briefing expires after two hours. A network failure after Telegram accepts a message can still cause a duplicate. AI briefings use the existing AI budget; these scheduled deliveries have not yet been checked live on your laptop.

Voice input and local Obsidian export are described in [VOICE_INPUT.md](VOICE_INPUT.md) and [OBSIDIAN_SETUP.md](OBSIDIAN_SETUP.md). Richer work actions are a future milestone. Live access must be verified for each connected account on your laptop.
