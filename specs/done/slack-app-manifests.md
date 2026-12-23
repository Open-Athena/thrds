# `slck app`: Slack app manifests as code (export, diff, apply, create)

## Status

- **Phase 1, done (2026-12-13):**
  - What's built:
    - `thrds/slack_app.py`: the token store and rotation, the header line, normalizing and diffing, and `AppClient`.
    - `thrds/slack_app_cli.py`: all eight verbs.
    - `tests/test_slack_app.py`: tests over mocked HTTP.
  - Decisions made while building:
    - Flags win: `-T` overrides the header line's team, which overrides "the only stored team". [Team selection](#auth-one-configuration-token-per-user-and-workspace) listed the header first, but the header section says flags override it, and that is what's built. `-a` works the same way for the app ID.
    - Slack calls go through `slack.api_request`, factored out of `SlackClient._request`. It gained `form=` (`tooling.tokens.rotate` only takes form fields) and `token=None` (no `Authorization` header).
    - `SlackApiError.response` is the `ok: false` body, so an `invalid_manifest`'s `errors` reach the CLI.
    - `apps.manifest.create` and `tooling.tokens.rotate` are in `_NOT_IDEMPOTENT`. A retry after a create that landed unseen would make a second app. A retry after a rotate that landed unseen would send a spent refresh token.
    - Errors carry Slack's error code and response, never the request (the manifest, the refresh token).
    - `apply -n` exits 0; `diff` is the exit-code check. `apply` with nothing to change says so on stderr and exits 0.
    - Expiry times print in UTC, e.g. `2026-12-13T06:26Z (in 12h 0m)`.
- **Phase 2, done (2026-12-13):** the [live check](#live-check) against PATH Data.
  - Built:
    - `EXPORT_DEFAULTS` replaces the guessed `EXPORT_ONLY`; see [Normalizing](#normalizing-for-diff-and-apply).
    - `tests/fixtures/slack-app/path-data-export.json` is PATH Data's real export. It holds no secrets: name, description, color, scopes and booleans.
  - Confirmed live:
    - `login`: mode 600 for the file, 700 for the dir.
    - `export`, `validate`, `link` and `diff`: exit 0 once `EXPORT_DEFAULTS` is applied.
    - The settings-page URLs:
      - `/general` is Basic Information.
      - `/oauth` is OAuth & Permissions.
      - `/install-on-team` is "Installed App Settings", with the Reinstall button and the bot token.
  - Write test (step 3): `apply -y` of a copy with one word added to the description, then `apply -y` of path's file to put it back. Neither changed scopes. Afterwards the export was byte-identical to the one taken before.
  - `create` was tested over mocked HTTP only. Every app on hand already exists.

## Why

Each project that posts to Slack should have its own app (PATH Data, ctbk, HBT Data, Crash Bot), and each repo should commit that app's `slack-manifest.yml`. path already does ([`slack-manifest.yml`][path-manifest]). Today the committed file is only documentation. The app was created by pasting it into the web UI, and nothing notices when the live app drifts from the file (a scope added in the UI, a renamed bot). Slack's manifest API can read, validate, update and create apps, so the committed file can be the source of truth.

Scope: a small local CLI that a person runs. Not CI (see [Why not CI](#why-not-ci)).

## Auth: one configuration token per user and workspace

The `apps.manifest.*` methods take an "app configuration token", not a bot or user token. Per Slack's docs:

- It belongs to a user and a workspace, not an app, so one token covers every app that user can manage in that workspace.
- It expires 12 hours after it's generated. It comes with a refresh token, from the same place: "Your App Configuration Tokens" at the bottom of <https://api.slack.com/apps>.
- [`tooling.tokens.rotate`][rotate] takes a refresh token and returns a new access token and a new refresh token. The docs don't say whether the old refresh token keeps working, so always store the new pair before using the new access token.
- Rotation doesn't add a row to the "Your App Configuration Tokens" table. Checked on 2026-12-14: HCCS showed two rows, and each row's Copy buttons gave the same pair, the stored one. After a rotate there were still two rows, both giving the new pair and "Expires in 12 hours". Deleting a row may revoke that shared pair; that wasn't tested.

Storage: `~/.config/thrds/slack-app-tokens.json`, file mode 600, dir mode 700, keyed by team ID:

```json
{"T…": {"user_id": "U…", "token": "xoxe.xoxp-…", "refresh_token": "xoxe-…", "exp": 1797100000}}
```

Rules:

- `slck app login` prompts for the refresh token with hidden input, or reads it from stdin with `-s/--stdin`. Never from argv. It rotates right away, which checks the token and returns team ID, user ID and expiry, and stores the result. Only the refresh token is needed; the access token generated next to it in the web UI can be ignored.
- Every other verb loads the entry and rotates first if `exp - now < 300`. Write atomically: a temp file in the same dir, created 0600, then `os.replace`. Hold an `fcntl.flock` on a sibling lock file across rotate and write, so two concurrent runs can't both rotate and leave a dead refresh token on disk.
- If rotation fails (e.g. `invalid_refresh_token`), say the stored token is dead, and to generate a new one at <https://api.slack.com/apps> and run `slck app login`.
- Never print or log token values. `slck app status` lists team ID, user ID and access-token expiry only. Errors from these calls must not include request bodies; the `tooling.tokens.rotate` body is the refresh token. Check what `request_shape` and `_api_error` put in messages.
- Team selection: the manifest's header line (below), else `-T/--team`, else the only stored team. Error if that's ambiguous.

`SlackClient` is channel-bound, so add a small client in `thrds/slack_app.py` on top of `_http.send` (retries, 429 handling) instead. Check each method's reference page for how it takes its token and body; `tooling.tokens.rotate` takes `refresh_token` as a form field with no `Authorization` header.

## Manifest file and header line

Convention: `slack-manifest.yml` at the repo root. Every verb also takes an optional path, for repos with several apps.

The file's first line records which app it belongs to, as a YAML comment, so the file stays a plain manifest that still pastes into the web UI:

```yaml
# thrds-slack-app: A… T…
```

That's the app ID, then the team ID. `create` and `link` write it; `-a/--app` and `-T/--team` override it.

## Verbs

All under `thrds slack app`, reachable as `slck app …`. Put the click group in `thrds/slack_app_cli.py` and attach it with `slack_cli.add_command(…)`, as `rewrite_cli` is; library code goes in `thrds/slack_app.py`. They sit under `app` because `slck diff`, `push` and `pull` are already session verbs.

| Verb | API | Does |
|---|---|---|
| `login` | `tooling.tokens.rotate` | Store a configuration token pair (above). |
| `status` | none | List stored teams: user ID, access-token expiry. |
| `link APP_ID [MANIFEST]` | `apps.manifest.export` | Check the token can read the app, then write the header line. For apps made in the web UI. |
| `export [-o FILE] [APP_ID]` | `apps.manifest.export` | Print the live manifest as YAML, header included, or write it to `FILE`. Bootstraps a repo whose app has no committed manifest. |
| `validate [MANIFEST]` | `apps.manifest.validate` | Print Slack's errors with their JSON pointers; exit 1 if any. |
| `diff [MANIFEST]` | `apps.manifest.export` | Unified diff from live to local, after normalizing. Exit 0 if equal, 1 if not. |
| `apply [-n] [-y] [MANIFEST]` | `validate`, `export`, `update` | Print the diff. If empty, say so and exit 0. Else confirm (skipped with `-y`) and update. `-n` stops after the diff. |
| `create [MANIFEST]` | `apps.manifest.create` | Refuse if the file already has a header line. Create the app, write the header line, print next steps. |

### Normalizing for `diff` and `apply`

Compare parsed structures, not text: the committed file has comments, the export doesn't, and Slack may fill in defaults. Normalize both sides the same way, dump each with `yaml.safe_dump(sort_keys=True)`, and diff with `difflib.unified_diff`, labeled `live` and the manifest's path.

- Sort the lists that are really sets: `oauth_config.scopes.{bot,user}`, `oauth_config.redirect_urls`, and `settings.event_subscriptions.{bot_events,user_events}`.
- Drop the keys Slack fills in on export, but only while they hold Slack's default. These are `EXPORT_DEFAULTS` in `thrds/slack_app.py`, with a comment per key.
  - PATH Data's real export (2026-12-13) added three keys its committed manifest doesn't have, all `false`: `oauth_config.pkce_enabled`, `settings.is_mcp_enabled` and `settings.app_level_token_rotation_enabled`. It had no `_metadata`, though the docs' example export does.
  - The plan was to drop the export-only keys from both sides outright. But then a file that sets `pkce_enabled: true` would diff as equal, and `apply` would never send it. An app changed in the web UI would hide the same way. Dropping a key only at its default keeps both cases visible.
  - PATH Data's export is the test fixture `tests/fixtures/slack-app/path-data-export.json`.

### Next steps after `apply` and `create`

Some steps have no API. Print them, with URLs under `https://api.slack.com/apps/<APP_ID>/`:

- `apply`, when the scopes changed: the installed tokens keep their old scopes until someone reinstalls. Print the install page URL, and say to check afterwards that the deployed `SLACK_BOT_TOKEN` still matches the token on the OAuth & Permissions page. `apply` compares the live and local scopes itself: Slack's `permissions_updated` is also `true` after a change to the redirect URLs alone (seen live 2026-12-23), which needs no reinstall.
- `create`:
  - Print the OAuth & Permissions page: install with its Install button, then copy the tokens shown there. The step names the tokens from the manifest's scopes: the User OAuth Token for user scopes, the Bot User OAuth Token for bot scopes.
    - This first printed the response's `oauth_authorize_url`, and always named the bot token. Creating an app for thrds itself (user scopes for `slck`, one bot scope for `promote`'s DM) showed both were wrong: that OAuth flow needs a redirect URL, which these manifests don't have, and thrds needs the user token.
  - Print the Basic Information page, to upload the icon. Manifests have no icon field and there's no icon API.
  - Don't print the response's `credentials` (client secret, signing secret, verification token). A bot that only posts doesn't need them, and they stay visible under Basic Information.

### Out of scope

- Icons, installs, and copying the bot token into `.envrc` and GitHub or Worker secrets stay manual.
- Inviting the bot to channels. A bot token with `channels:join` could call `conversations.join` for public channels, but that uses the bot token, not the manifest API. Add later if wanted.
- A TS version. This is a CLI for people, not a library feature, so Python only.

## Why not CI

A CI drift check would need the configuration token as a secret. Every run would rotate it and have to write the new refresh token back to the secret store. CI would then hold a credential that can rewrite every app the user manages in the workspace. Running `slck app diff` locally, when touching a manifest, gets most of the value.

## Tests

Use mocked HTTP, as in `tests/http_fakes.py`, with exact-equality assertions on output:

- Rotation:
  - An expired entry triggers one rotate call, then the file holds the new pair at mode 600.
  - A fresh entry triggers no rotate call.
  - The lock is taken around rotate and write. A unit test is enough; no real race needed.
- `login -s` reads stdin, stores the entry, and prints team, user and expiry. Assert the exact output, which proves no token value is in it.
- `diff` compares a fixture export with a local YAML that differs in one scope and in scope order. The exact diff lines show only the real change. Exit codes are 0 and 1.
- `apply`:
  - An added scope prints the exact next-steps output; a redirect-URL change alone prints none, even with `permissions_updated: true`.
  - `-n` makes no `update` call.
- `create`:
  - The header line is written first and the rest of the file is unchanged.
  - The output has the authorize URL and no credential values.
- Header line: present, absent, and overridden by `-a` or `-T`.

## Live check

1. Ryan generates a configuration token for the HCCS workspace at <https://api.slack.com/apps>, then runs `slck app login` (hidden prompt).
2. In `~/c/hccs/path`, run `slck app link <PATH Data's app ID>`, then `slck app diff`.
   - Expect exit 0.
   - If there's drift, show it and ask whether to fix the file or the app.
   - Result (2026-12-13): the first `diff` showed only the three filled-in defaults (see [Normalizing](#normalizing-for-diff-and-apply)). After handling them, `diff` and `validate` exit 0. `link` wrote the header line, which is left uncommitted in path.
3. Write to a live app only with Ryan's go-ahead. Either:
   - `apply` a one-word `description` change to PATH Data, then change it back.
   - Use `create` for a new app. The HBT app already exists now (HBT Data), so `create` would need a different app.
   - Result (2026-12-13): `apply` changed PATH Data's description and then put it back. `diff` exits 0 again, and the export is byte-identical to the one taken before.

## Where it's used

- **path**: linked (2026-12-13); the header line is uncommitted in path.
- **ctbk**: linked (2026-12-14). Its manifest was pushed as `28cb2517`. The header line is committed locally as `58458e83` and not pushed yet.
- **hbt**: `specs/slack-app.md`. The app exists now as HBT Data, also in the apps list on 2026-12-13. `link` it, or `export` a manifest from it.
- **nj-crashes** (Crash Bot): no committed manifest. `slck app export -o slack-manifest.yml` bootstraps it.

[path-manifest]: https://github.com/hudcostreets/path/blob/main/slack-manifest.yml
[rotate]: https://docs.slack.dev/reference/methods/tooling.tokens.rotate
