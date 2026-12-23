# `slck app install`: OAuth install from the CLI, delivering webhook URLs and tokens without copy/paste

## Status

Written 2026-12-23, from the session of a site repo that uses thrds, after `slck app create` made the "Cloudflare Alerts" app there. The OAuth details below were checked against Slack's docs the same day ([install guide][oauth-guide], [`oauth.v2.access`][oauth-v2-access], [PKCE][pkce], [incoming webhooks][webhooks-guide]).

- **Phase 0 passed** (2026-12-23): Slack redirects to `http://localhost` with a code for a bot-scoped app. `slck app delete` (a follow-on below) was built for the probe's cleanup.
- **Phases 1–3 built** (2026-12-23), with tests. Live check 3 passed the same day; live check 2 (the Cloudflare Alerts webhook) is still to do, from that site repo's session.
  - `thrds/slack_app.py`: `JsonStore` (the token store's file handling, factored out), `TokenStore` and `CredStore` (`~/.config/thrds/slack-app-credentials.json`) on it, `AppCreds`. `AppClient.create` returns the client credentials, and `slck app create` stores them.
  - `thrds/slack_app_install.py`: `install_outputs`, `missing_redirect`, `authorize_url`, `Callback` (the one-shot server), `oauth_access` / `check_client_id`, `Installed`, the sinks (`Sink`, `envrc_set`, `parse_outputs`, `plan_outputs`, `deliver`). `api_request` gained `basic=(client_id, client_secret)`; `oauth.v2.access` and `oauth.v2.exchange` are in `_NOT_IDEMPOTENT`.
  - `slck app creds` and `slck app install` in `thrds/slack_app_cli.py`; `create`'s next steps are `next_steps` there.
  - Tests: `tests/test_slack_app_install.py`. The callback is driven over real HTTP by a fake browser thread; the sink commands are faked.
- Differences from the requirements below:
  - **`creds -c CLIENT_ID`**: the client ID may come from argv. It isn't secret (every authorize URL carries it), and `-s` needs it from somewhere other than stdin. The secret still never does.
  - **`creds` checks only the client ID.** Nothing tests a client secret short of exchanging a real code. Checked live 2026-12-23 against the thrds app: `oauth.v2.access` with a made-up code answers `invalid_code` for every mix of right and wrong client ID and secret, so the first build's check (which read `invalid_code` as "the pair passed") passed a random secret. `oauth.v2.access` with a made-up refresh token answers `invalid_refresh_token` for every mix too. `oauth.v2.exchange` with a made-up token answers `invalid_client_id` for an unknown client ID and `token_rotation_not_enabled` for a known one, whatever the secret; it reads the client only from the form body (Basic auth gets `invalid_arguments`). So `creds` calls that and says the secret gets tested at the install, and `install` turns a `bad_client_secret` / `invalid_client_id` from the exchange into a pointer to `slck app creds`.
  - **`install` reads the scopes from the live app** (`apps.manifest.export`, already read for the redirect check), not the local file: they're what Slack will grant. With `-a` and no MANIFEST argument, no manifest file is read.
  - **Expected values**: a bot token counts only for a bot scope other than `incoming-webhook`. Slack also returns one for a webhook-only app; the summary reports it as made, not kept, with the page that lists it.
  - **The default port is 29382**, the probe's.
  - **Reinstalls**: Slack doesn't say whether an app already had a webhook, so the summary notes "each install adds a webhook" whenever one was made.

## Context

`slck app` ([`specs/done/slack-app-manifests.md`][manifests-spec]) covers an app's configuration: `create`, `link`, `export`, `diff`, `apply`. It stops at installing. That spec put "installs, and copying the bot token into `.envrc` and GitHub or Worker secrets" out of scope, so every app still ends with clicks in the browser and a secret pasted by hand.

The case that prompted this: Cloudflare's billing budget alerts post to Slack through an incoming webhook URL. `slck app create` made the app (`A0ALERTS` in workspace `T0TEAM`; its manifest is the site repo's `slack-manifest.yml`, uncommitted). What remained was manual:

1. Click "Install to Workspace" on OAuth & Permissions, pick the channel (`#cloudflare-alerts`, private, `C0ALERTS`), click Allow.
2. Find the new URL on the app's Incoming Webhooks page (`https://api.slack.com/apps/<APP_ID>/incoming-webhooks`), copy it, and paste it into Cloudflare.

`create`'s printed next steps were also wrong for this app. They said to copy the "Bot User OAuth Token", which a webhook-only app doesn't need, and didn't mention the Incoming Webhooks page.

Slack returns everything an install makes in one place: the `oauth.v2.access` response. If thrds runs the OAuth flow itself, with a local callback, it gets the webhook URL, the bot token and the user token there, and can send each one straight to where it goes. The same verb then covers the post-`create` step for every app (PATH Data, ctbk, HBT Data, Crash Bot, thrds itself), not only webhooks.

## Requirements

### Phase 0: check that Slack redirects to `http://localhost`

The whole design depends on this, so check it first, by hand, before building anything.

- `slck app validate` accepts `http://localhost:8765/callback`, `https://localhost:8765/callback` and `http://127.0.0.1:8765/callback` in `oauth_config.redirect_urls` (checked 2026-12-23). That only shows the manifest is well-formed. Slack has a history of requiring HTTPS redirects, and the authorize step may still refuse an `http://` one.
- **Probe, 2026-12-23: passed.** A throwaway app (`A0PROBE`, "thrds-oauth-probe": bot scope `chat:write`, redirect URL `http://localhost:29382/callback`, PKCE off, made with `apps.manifest.create`) got Slack's normal "Allow … to access Slack" screen for `/oauth/v2/authorize?…&scope=chat:write&redirect_uri=http://localhost:29382/callback&state=…&team=T0TEAM`, with no redirect error. Allow sent the browser to `http://localhost:29382/callback?code=…&state=…`; a listener on `127.0.0.1:29382` received a 93-character `code` and the `state` it sent. (The first Allow found no listener; reloading the tab once one was up delivered the same redirect.) The code wasn't redeemed: the probe never kept the client secret. The app was then deleted with `slck app delete`.
- The docs expect it to pass. The [PKCE page][pkce] says redirects to `localhost` (its example is `http://localhost:8080/auth`) are "desktop redirects" for an app that has opted into PKCE, and that for an app that never enabled PKCE they "will be treated like a server redirect". So `http://localhost` is a valid redirect, and for our apps (PKCE off) it may request bot scopes. The probe confirms this before anything is built.
- Probe: create a throwaway app with one bot scope (`incoming-webhook` works) and a `http://localhost:<port>/callback` redirect URL. Listen on the port (e.g. `python3 -m http.server <port>`) and open `https://slack.com/oauth/v2/authorize?client_id=…&scope=incoming-webhook&redirect_uri=…`. Pass if the browser lands on the listener with `?code=…`. Then delete the throwaway app (`apps.manifest.delete`, or Basic Information → Delete App).
- If Slack refuses `http://localhost`, stop and write up the options in this spec before building. Candidates:
  - `https://localhost` with a self-signed certificate. The browser shows a certificate warning.
  - A hosted HTTPS relay that 302s to `http://localhost:<port>/callback`, passing `code` and `state` through. For example, a route on `thrds.oa.dev`, with the port carried in `state`. Slack does match a `redirect_uri` that's a subpath of a configured URL (configured `https://example.com/path` accepts `https://example.com/path/subdir/other`); scheme, host and port must match exactly ([install guide][oauth-guide]).

### Phase 1: keep the client credentials from `create`

- OAuth needs the app's client ID and client secret. `apps.manifest.create` returns both in `credentials`; `AppClient.create` throws them away today (see its docstring).
- Store `client_id` and `client_secret`, keyed by app ID, in a mode-600 file next to the token store, e.g. `~/.config/thrds/slack-app-credentials.json`. Use the same rules as `TokenStore`: dir mode 700, atomic write, `flock`. Factor the shared JSON-store code instead of copying it.
  - Don't store `signing_secret` or `verification_token`: nothing here uses them.
  - Never print or log any of these values.
- Apps made before this change, or in the web UI, need a way in. Add `slck app creds [-a APP] [-s] [MANIFEST]`:
  - Prompt for the client ID with visible input (it isn't secret), and for the client secret with hidden input. With `-s`, read the secret from stdin (`pbpaste | slck app creds -s`). Never take either from argv.
  - Both are on the app's Basic Information page (`app_page(app_id, 'general')`). `apps.manifest.export` doesn't return them.
  - Check what was entered before storing it. If no Slack call can check a client ID/secret pair without a code, say so in the output, and let the first `install` be the check.

### Phase 2: `slck app install`

`slck app install [-o KIND=SINK]... [-B] [-p PORT] [-a APP] [-T TEAM] [MANIFEST]`

1. Read the manifest. The app and team come from the header line (overridden by `-a`/`-T`), as in the other verbs. Load the app's stored client credentials, or fail with "run `slck app creds`".
2. Check the live app (`apps.manifest.export`) has `http://localhost:<PORT>/callback` in `oauth_config.redirect_urls`. That's what Slack enforces, not the local file. If it's missing, fail before opening anything, and print the YAML lines to add followed by "then `slck app apply`". The manifest stays the source of truth; `install` doesn't edit it.
3. Parse and check every `-o` before the flow starts. The code is single-use, so a sink that fails after the exchange could lose the value (see "Sinks" below).
4. Listen on `127.0.0.1:<PORT>` only. Make a random `state` (`secrets.token_urlsafe`). Build the authorize URL:
   - Fixed parts: `https://slack.com/oauth/v2/authorize`, plus `client_id`, `redirect_uri`, `state`, and `team=<TEAM_ID>`. `team` is a hint, not a pin: Slack can drop it silently when the user's browser is signed in to another workspace. An app that isn't distributed (all of ours) can only be installed on the workspace that owns it, so there it can't go astray, but step 7 checks the result anyway.
   - `scope` is the manifest's bot scopes, comma-joined; `user_scope` is its user scopes.
   - Print the URL to stderr. It holds nothing secret. Open it with `webbrowser.open` unless `-B/--no-browser` is given. The user has many Chrome profiles, and the default one may not be signed in to this workspace, so the printed URL is the fallback.
5. Wait for one request to `/callback`, with a timeout of about 10 minutes (Slack's codes expire after 10 minutes):
   - A `state` mismatch gets a 400; keep waiting.
   - `error=access_denied` (the user clicked Cancel) exits 1 with a one-line message.
   - A `code` gets a small HTML page saying "done, back to the terminal". The page never includes the code or any token. Then stop the server.
6. Exchange the code with `oauth.v2.access`: form fields `code` and `redirect_uri` (required, since the authorize step sent it; a mismatch is `bad_redirect_uri`), and the client ID and secret as HTTP Basic auth (`Authorization: Basic base64(client_id:client_secret)`). Slack accepts them as form fields too, but "strongly recommend[s]" Basic, and it keeps the secret out of the body. `api_request` sends only `Bearer` tokens today, so it needs a way to pass this header. Add `oauth.v2.access` to `_NOT_IDEMPOTENT`: codes are single-use, so a retry after an exchange that landed unseen fails with `invalid_code` and hides the real result.
7. Check `team.id` against the expected team, and fail (before any sink) if it differs. Then take whichever of these are present:
   - `incoming_webhook.url`, with `incoming_webhook.channel` and `channel_id` for the summary (the object also has `configuration_url`; [incoming webhooks guide][webhooks-guide])
   - `access_token` (bot, `xoxb-`; `token_type: bot`, with `bot_user_id`)
   - `authed_user.access_token` (user, `xoxp-`)
8. Send each value to its sinks. Print a summary that names each value without showing it: its prefix and length, the channel for a webhook, and where it went. For example:
   ```
   webhook for #cloudflare-alerts (C0ALERTS): clipboard
   bot token (xoxb-…, 57 chars): SLACK_BOT_TOKEN in ./.envrc, gh secret SLACK_BOT_TOKEN
   ```
   If the response holds a value that no `-o` asked for, say it was made and dropped, and how to get it again (reinstall, or the OAuth & Permissions page for tokens).

The parameter and field names above were checked against [`oauth.v2.access`][oauth-v2-access], the [install guide][oauth-guide] and the [incoming webhooks guide][webhooks-guide] (2026-12-23).

#### Sinks

`-o KIND=SINK`, repeatable. `KIND` is `webhook`, `bot` or `user`. `SINK` is one of:

| Sink | Does |
|---|---|
| `clipboard` | `pbcopy` on macOS (`wl-copy`/`xclip` on Linux, if present). For pasting into a web form, like Cloudflare's. |
| `envrc:VAR` | Replace the `export VAR=…` line in `./.envrc`, or append one, then `chmod 600`. `envrc:VAR@PATH` names another file. |
| `gh:NAME` | `gh secret set NAME`, with the value on stdin. `gh:NAME@OWNER/REPO` passes `-R`. |
| `wrangler:NAME` | `wrangler secret put NAME`, with the value on stdin. |

Rules:

- A value never goes in argv or on stdout or stderr, and never into a log.
- With no `-o` and exactly one value expected (e.g. a webhook-only manifest), default to `clipboard`. With several values expected and no `-o`, fail before opening the browser, and list the kinds the manifest's scopes will produce.
- If a sink fails after the exchange, copy that value to the clipboard and say so, instead of dropping it. If the clipboard fails too, tell the user how to get the value again.

#### Reinstalls make more webhooks

Each install that includes `incoming-webhook` adds a webhook for the channel picked. The earlier ones keep working and stay listed on the Incoming Webhooks page. So `install` on a webhook app that's already installed means "add another webhook", which is also how one app posts to several channels. Say this in `install --help`, and in the summary when the app already had a webhook. That can be checked only if Slack reports it; otherwise state it as a general note.

### Phase 3: fix `create`'s next steps

- Keep the credentials (Phase 1).
- When the manifest's bot scopes include `incoming-webhook`:
  - The step names the webhook URL and the Incoming Webhooks page (`app_page(app_id, 'incoming-webhooks')`).
  - If `incoming-webhook` is the only bot scope, don't name the Bot User OAuth Token.
  - `token_names` (or its replacement) returns what installing makes: webhook URL, bot token, user token.
- When the live app has the localhost redirect URL, lead with `slck app install …` as the next step, and keep the by-hand steps as the fallback. Otherwise, mention that adding the redirect URL enables `install`.
- Update `AppClient.create`'s docstring and the README's `slck app` section.

### Possible follow-ons (not required)

- `slck app create -i/--install [-o …]`, chaining the two, for the "give me an app and a webhook" case in one command.
- `slck app init --webhook NAME [-o FILE]`, writing a starter manifest. Note that Slack's validation requires `features.bot_user` for any bot scope, `incoming-webhook` included ("/oauth_config/scopes/bot: Oauth requires bot_user"); the Cloudflare Alerts manifest needed it.
- ~~`slck app delete` (`apps.manifest.delete`), for throwaway apps like Phase 0's.~~ Built 2026-12-23: `slck app delete [-T TEAM] [-y] APP_ID` reads the app's manifest first, names the app in its prompt, then deletes it. Tests: `test_delete_*` in `tests/test_slack_app.py`.

## Implementation notes

- Library code goes in `thrds/slack_app.py`, CLI in `thrds/slack_app_cli.py`, as before. The local callback server can borrow its shape from `thrds/versions_view/__init__.py` (`ThreadingHTTPServer`), but a one-shot `HTTPServer` with `handle_request()` in a loop until the code arrives is enough.
- Default port: choose one fixed port, unlikely to collide (e.g. hash-derived), and document it. Every app's manifest then uses the same redirect URL. `-p` overrides it, but must match a redirect URL on the app.
- `SlackApiError` carries Slack's response, not the request, so a failed `oauth.v2.access` doesn't leak `client_secret` or `code` into errors. `request_shape` only looks at `text`/`blocks`. Keep it that way, and make sure a successful response (which holds the tokens) is never logged or put into an exception.
- Writing `.envrc`: rewrite only the `export VAR=` line (match `^export VAR=` or `^VAR=`), and keep every other line byte-for-byte. Write it atomically, then set mode 600. `direnv` will need `direnv allow` afterwards: say so.
- `gh`/`wrangler`: run them through `subprocess.run(..., input=value)`, and check the exit code. `wrangler` picks up the project's `CLOUDFLARE_API_TOKEN` from `direnv`. Run it from the cwd, and don't pass account flags.
- PKCE would remove the need for a client secret, but it's rejected, and the [docs][pkce] settle it: turning it on marks the app a public client, one-way (undoing it takes Slack support); a `localhost` redirect then counts as a "desktop redirect", and desktop redirects can't request bot scopes, so `install` couldn't make webhooks or bot tokens. Leave it off.
- `_errors` in `slack_app_cli.py`: add any new exception types (e.g. no stored credentials, sink failure), so they print one line instead of a traceback.

## Acceptance criteria

Tests (mocked HTTP as in `tests/http_fakes.py`; exact-equality assertions on output):

- `create` stores `client_id`/`client_secret` from a mocked `credentials`, at mode 600, and its output contains no credential values.
- `create`'s next steps, exact output, for:
  - a webhook-only manifest: the webhook step, no bot-token step
  - `incoming-webhook` plus `chat:write`: both
  - a user-scopes-only manifest: unchanged from today
- `creds -s` stores the pair from stdin and prints no values.
- `install`:
  - Fails before any network call or browser when the credentials are missing, or when an `-o` doesn't parse.
  - Fails when the live export lacks the redirect URL, printing the YAML lines to add.
  - Callback server, driven by real HTTP requests from a test thread:
    - a wrong `state` gets a 400 and the server keeps waiting
    - `error=access_denied` exits 1
    - a good `code` leads to exactly one `oauth.v2.access` call, with the expected form fields
  - Sinks, through a fake runner and a fake clipboard:
    - the value arrives on stdin, and never in argv
    - the `.envrc` rewrite replaces an existing line, or appends one, leaves every other line intact, and ends at mode 600
    - a failing sink falls back to the clipboard
  - The summary output is exact, and holds no token or URL values.
  - `oauth.v2.access` is in `_NOT_IDEMPOTENT`.

Live check (each write only with Ryan's go-ahead):

1. ~~Phase 0's probe, recording the result in this spec.~~ Done 2026-12-23 (see Phase 0).
2. On the site's Cloudflare Alerts app (`A0ALERTS`; manifest at the site repo's `slack-manifest.yml`):
   - `slck app creds` (secret via `pbpaste`)
   - add the redirect URL to the manifest and `slck app apply`
   - `slck app install -o webhook=clipboard`, picking `#cloudflare-alerts`
   - Check by pasting the URL into Cloudflare's Slack destination and sending a test notification, if Cloudflare offers one, or `curl -d '{"text":"test"}'` with the URL read from the clipboard inside a script, never in argv.
   - If Ryan has already installed the app by hand, this adds a second webhook. Remove the extra one on the Incoming Webhooks page afterwards, unless it replaces the first.
3. ~~One token install, e.g. reinstalling thrds' own app (`ORG/thrds-app/slack-manifest.yml`) with `-o user=envrc:THRDS_SLACK_TOKEN@ORG/.envrc`. Check that `slck` still works with the token afterwards.~~ Done 2026-12-23: thrds' own app (`A0THRDS`) got `redirect_urls: [http://localhost:29382/callback]` and `slck app apply`, then `slck app creds` (the real secret via `pbpaste`, after a random one showed the first `creds` check was wrong; see Status), then `slck app install -o user=envrc:THRDS_SLACK_TOKEN@ORG/.envrc -o bot=envrc:THRDS_SLACK_BOT_TOKEN@ORG/.envrc`. The first run timed out (no Allow within 10 minutes); the second wrote both lines (`.envrc` stayed mode 600, one line each). `auth.test` passed for both tokens (user `ryan` with the manifest's user scopes; bot `thrds` with `chat:write,reactions:write`), and `slck history -r '#thrds-e2e'` worked with the new user token.

When done, move this spec to `specs/done/`, and update the "Out of scope" section of `specs/done/slack-app-manifests.md` to point here.

[manifests-spec]: done/slack-app-manifests.md
[oauth-v2-access]: https://docs.slack.dev/reference/methods/oauth.v2.access
[oauth-guide]: https://docs.slack.dev/authentication/installing-with-oauth
[pkce]: https://docs.slack.dev/authentication/using-pkce
[webhooks-guide]: https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks
