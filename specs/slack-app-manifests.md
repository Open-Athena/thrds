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
    - `EXPORT_ONLY` holds only `_metadata`, taken from the docs' example export. The live export decides the rest.
- **Phase 2, open:** the [live check](#live-check), which needs a configuration token. Then:
  - Settle `EXPORT_ONLY` from PATH Data's real export.
  - Commit that export, scrubbed, as a test fixture.
  - Confirm the settings-page URLs printed after `apply` and `create` (`/general`, `/oauth`, `/install-on-team`).

## Why

Each project that posts to Slack should have its own app (PATH Data, ctbk, HBT Data, Crash Bot), and each repo should commit that app's `slack-manifest.yml`. path already does ([`slack-manifest.yml`][path-manifest]). Today the committed file is only documentation. The app was created by pasting it into the web UI, and nothing notices when the live app drifts from the file (a scope added in the UI, a renamed bot). Slack's manifest API can read, validate, update and create apps, so the committed file can be the source of truth.

Scope: a small local CLI that a person runs. Not CI (see [Why not CI](#why-not-ci)).

## Auth: one configuration token per user and workspace

The `apps.manifest.*` methods take an "app configuration token", not a bot or user token. Per Slack's docs:

- It belongs to a user and a workspace, not an app, so one token covers every app that user can manage in that workspace.
- It expires 12 hours after it's generated. It comes with a refresh token, from the same place: "Your App Configuration Tokens" at the bottom of <https://api.slack.com/apps>.
- [`tooling.tokens.rotate`][rotate] takes a refresh token and returns a new access token and a new refresh token. The docs don't say whether the old refresh token keeps working, so always store the new pair before using the new access token.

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
- Don't guess which keys Slack adds on export. Export PATH Data first and diff it against path's committed manifest. Drop exactly the export-only keys that turn up (`_metadata` probably among them), as a named list with a comment per key. Commit that export as a test fixture; manifests hold no secrets, but check anyway.

### Next steps after `apply` and `create`

Some steps have no API. Print them, with URLs under `https://api.slack.com/apps/<APP_ID>/`:

- `apply`, when the response has `permissions_updated: true`: the scopes changed, and the installed token doesn't have the new ones until someone reinstalls. Print the install page URL, and say to check afterwards that the deployed `SLACK_BOT_TOKEN` still matches the token on the OAuth & Permissions page.
- `create`:
  - Print the response's `oauth_authorize_url`, to install the app.
  - Print the OAuth & Permissions page, where the bot token shows up after install.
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
  - A response with `permissions_updated: true` prints the exact next-steps output.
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
3. Write to a live app only with Ryan's go-ahead. Either:
   - `apply` a one-word `description` change to PATH Data, then change it back.
   - Use `create` for the HBT app, which doesn't exist yet (`~/c/hccs/hbt/specs/slack-app.md`).

## Where it's used

- **path**: has `slack-manifest.yml`; needs the header line (`link`).
- **ctbk**: manifest committed locally in `aacfce5e`, not pushed yet. The app isn't created yet. If it's made through the web UI first, `link` it afterwards.
- **hbt**: `specs/slack-app.md`; the app isn't created yet.
- **nj-crashes** (Crash Bot): no committed manifest. `slck app export -o slack-manifest.yml` bootstraps it.

[path-manifest]: https://github.com/hudcostreets/path/blob/main/slack-manifest.yml
[rotate]: https://docs.slack.dev/reference/methods/tooling.tokens.rotate
