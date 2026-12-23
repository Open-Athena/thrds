"""`thrds slack app …` (`slck app …`): Slack app manifests as code.

Library: `thrds/slack_app.py`; design: `specs/done/slack-app-manifests.md`.
"""
from __future__ import annotations

import re
import secrets
import sys
import webbrowser
from collections.abc import Callable
from functools import wraps
from pathlib import Path

import click

from .slack import SlackApiError
from .slack_app import (
    DEFAULT_MANIFEST,
    HEADER_PREFIX,
    AppClient,
    AppCreds,
    CredStore,
    Header,
    ManifestFile,
    NoCreds,
    NoToken,
    Problem,
    TokenDead,
    TokenStore,
    app_page,
    diff,
    export_text,
    fmt_exp,
    fresh_token,
    login,
    pick_team,
    problems,
    read_header,
    scope_changes,
    with_header,
)
from .slack_app_install import (
    DEFAULT_PORT,
    Callback,
    CallbackTimeout,
    InstallDenied,
    Installed,
    SinkError,
    authorize_url,
    check_client_id,
    deliver,
    install_outputs,
    missing_redirect,
    oauth_access,
    parse_outputs,
    plan_outputs,
    redirect_uri,
)


def err(*msg) -> None:
    print(*msg, file=sys.stderr)


def _errors(fn: Callable) -> Callable:
    """Known failures as a one-line `click.ClickException` (exit 1), not a traceback. Slack's error messages hold
    only the error code and the response, never the request (which carries the manifest or the refresh token)."""
    @wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except (NoToken, NoCreds, TokenDead, ValueError, FileNotFoundError, SlackApiError, SinkError, InstallDenied, CallbackTimeout) as e:
            raise click.ClickException(str(e)) from e
    return wrapper


def _client(team: str | None) -> tuple[AppClient, str]:
    store = TokenStore()
    team_id = pick_team(store.load(), team)
    return AppClient(fresh_token(store, team_id).token), team_id


def _manifest(path: str | None) -> ManifestFile:
    return ManifestFile.read(Path(path or DEFAULT_MANIFEST))


def _app_id(mf: ManifestFile, app: str | None) -> str:
    if app is not None:
        return app
    if mf.header is None:
        raise click.ClickException(f"{mf.path} has no `{HEADER_PREFIX}` line: run `slck app link APP_ID`, or pass -a/--app")
    return mf.header.app_id


def _team(mf: ManifestFile | None, team: str | None) -> str | None:
    """``-T`` wins over the header line's team; ``None`` means the only stored team."""
    if team is not None:
        return team
    return mf.header.team_id if mf is not None and mf.header is not None else None


def _print_problems(ps: list[Problem]) -> None:
    for p in ps:
        click.echo(str(p))


@click.group("app")
def app_cli():
    """Slack app manifests as code: a committed `slack-manifest.yml` is the app's source of truth.

    `login` once per workspace (an app configuration token, from "Your App
    Configuration Tokens" at https://api.slack.com/apps), then `link` (or
    `export`) to tie the file to its app, `diff` to check for drift, and
    `apply` to push the file. `create` makes a new app from the file, and
    `delete` removes one. `install` runs an app's OAuth flow and sends the
    webhook URL and tokens it makes where they go (`creds` first, for an app
    `create` didn't make). See `specs/done/slack-app-manifests.md` and
    `specs/slack-app-install.md`.
    """


@app_cli.command("login")
@click.option("-s", "--stdin", "from_stdin", is_flag=True, help="Read the refresh token from stdin, not a hidden prompt.")
@_errors
def app_login(from_stdin: bool):
    """Store a configuration token for its workspace (asks for the refresh token, `xoxe-…`)."""
    if from_stdin:
        refresh = sys.stdin.readline().strip()
    else:
        refresh = click.prompt("Refresh token (xoxe-…)", hide_input=True, err=True).strip()
    if refresh.startswith("xoxe.xoxp-"):
        raise click.ClickException("that's the access token: give the refresh token (`xoxe-…`), shown below it")
    if not refresh.startswith("xoxe-"):
        raise click.ClickException("expected a refresh token, starting `xoxe-`")
    entry = login(TokenStore(), refresh)
    click.echo(f"{entry.team_id}: user {entry.user_id}, access token expires {fmt_exp(entry.exp)}")


@app_cli.command("status")
def app_status():
    """List stored teams: user ID and access-token expiry (each call rotates an expiring token)."""
    entries = TokenStore().load()
    if not entries:
        err("no configuration tokens stored: run `slck app login`")
        return
    for team, e in sorted(entries.items()):
        click.echo(f"{team}: user {e.user_id}, access token expires {fmt_exp(e.exp)}")


@app_cli.command("link")
@click.option("-T", "--team", help="Team ID (default: the manifest's header line, else the only stored team).")
@click.argument("app_id")
@click.argument("manifest", required=False)
@_errors
def app_link(team: str | None, app_id: str, manifest: str | None):
    """Tie MANIFEST (default `slack-manifest.yml`) to APP_ID: check the token can read the app, then write the
    header line. For apps made in the web UI."""
    mf = _manifest(manifest)
    client, team_id = _client(_team(mf, team))
    live = client.export(app_id)
    mf.path.write_text(with_header(mf.text, Header(app_id, team_id)))
    name = (live.get("display_information") or {}).get("name")
    click.echo(f"{mf.path}: linked to {name + ' ' if name else ''}({app_id}) in {team_id}")


@app_cli.command("export")
@click.option("-o", "--output", help="Write to this file (default: stdout).")
@click.option("-T", "--team", help="Team ID (default: the header line, else the only stored team).")
@click.argument("app_id", required=False)
@_errors
def app_export(output: str | None, team: str | None, app_id: str | None):
    """Print APP_ID's live manifest as YAML, header line first (APP_ID defaults to the header line of `-o`'s file,
    else of `slack-manifest.yml`)."""
    header_from = Path(output or DEFAULT_MANIFEST)
    header = read_header(header_from.read_text()) if header_from.exists() else None
    if app_id is None:
        if header is None:
            raise click.ClickException(f"no APP_ID given, and {header_from} has no `{HEADER_PREFIX}` line")
        app_id = header.app_id
    if team is None and header is not None:
        team = header.team_id
    client, team_id = _client(team)
    text = export_text(client.export(app_id), Header(app_id, team_id))
    if output is None:
        click.echo(text, nl=False)
    else:
        Path(output).write_text(text)
        err(f"wrote {output}")


@app_cli.command("validate")
@click.option("-a", "--app", help="App ID (default: the header line's).")
@click.option("-T", "--team", help="Team ID (default: the header line's, else the only stored team).")
@click.argument("manifest", required=False)
@_errors
def app_validate(app: str | None, team: str | None, manifest: str | None):
    """Print Slack's problems with MANIFEST (default `slack-manifest.yml`), one `POINTER: MESSAGE` per line; exit 1
    if any."""
    mf = _manifest(manifest)
    app_id = app if app is not None else (mf.header.app_id if mf.header else None)
    client, _ = _client(_team(mf, team))
    ps = client.validate(mf.manifest, app_id)
    if ps:
        _print_problems(ps)
        sys.exit(1)
    err(f"{mf.path}: valid")


@app_cli.command("diff")
@click.option("-a", "--app", help="App ID (default: the header line's).")
@click.option("-T", "--team", help="Team ID (default: the header line's, else the only stored team).")
@click.argument("manifest", required=False)
@_errors
def app_diff(app: str | None, team: str | None, manifest: str | None):
    """Unified diff from the live app to MANIFEST (default `slack-manifest.yml`), after normalizing both. Exit 0 if
    they match, 1 if not."""
    mf = _manifest(manifest)
    app_id = _app_id(mf, app)
    client, _ = _client(_team(mf, team))
    lines = diff(client.export(app_id), mf.manifest, str(mf.path))
    click.echo("".join(lines), nl=False)
    sys.exit(1 if lines else 0)


@app_cli.command("apply")
@click.option("-a", "--app", help="App ID (default: the header line's).")
@click.option("-n", "--dry-run", is_flag=True, help="Stop after printing the diff.")
@click.option("-T", "--team", help="Team ID (default: the header line's, else the only stored team).")
@click.option("-y", "--yes", is_flag=True, help="Update without asking.")
@click.argument("manifest", required=False)
@_errors
def app_apply(app: str | None, dry_run: bool, team: str | None, yes: bool, manifest: str | None):
    """Make the live app match MANIFEST (default `slack-manifest.yml`): validate, print the diff, confirm, update."""
    mf = _manifest(manifest)
    app_id = _app_id(mf, app)
    client, team_id = _client(_team(mf, team))
    ps = client.validate(mf.manifest, app_id)
    if ps:
        _print_problems(ps)
        sys.exit(1)
    live = client.export(app_id)
    lines = diff(live, mf.manifest, str(mf.path))
    if not lines:
        err(f"{mf.path}: app {app_id} already matches")
        return
    click.echo("".join(lines), nl=False)
    if dry_run:
        return
    if not yes:
        click.confirm(f"Update app {app_id} in {team_id}?", abort=True, err=True)
    client.update(app_id, mf.manifest)
    click.echo(f"updated app {app_id}")
    changes = scope_changes(live, mf.manifest)
    if changes:
        click.echo("\n".join([
            f"Scopes changed ({', '.join(changes)}): the installed tokens keep their old scopes until the app is reinstalled.",
            f"  Reinstall: {app_page(app_id, 'install-on-team')}",
            f"  Then check the deployed SLACK_BOT_TOKEN still matches the Bot User OAuth Token at {app_page(app_id, 'oauth')}",
        ]))


@app_cli.command("delete")
@click.option("-T", "--team", help="Team ID (default: the only stored team).")
@click.option("-y", "--yes", is_flag=True, help="Delete without asking.")
@click.argument("app_id")
@_errors
def app_delete(team: str | None, yes: bool, app_id: str):
    """Delete APP_ID for good, e.g. a throwaway app: its installs and tokens go with it, and there's no undo.

    Reads the app's manifest first, to name it in the prompt (a wrong ID shows up there) and to fail before deleting
    anything if the configuration token can't reach it.
    """
    client, team_id = _client(team)
    name = (client.export(app_id).get("display_information") or {}).get("name")
    if not yes:
        click.confirm(f"Delete app {app_id} ({name}) from {team_id}? Its tokens stop working; there's no undo.", abort=True, err=True)
    client.delete(app_id)
    click.echo(f"deleted app {app_id} ({name}) from {team_id}")


_VALUE_NAMES = {"webhook": "the webhook URL", "bot": "the Bot User OAuth Token", "user": "the User OAuth Token"}


def next_steps(app_id: str, manifest: dict) -> list[str]:
    """`create`'s next steps: install (with `slck app install` when the manifest lists its redirect URL), keep what
    the install makes, upload the icon."""
    made = install_outputs(manifest)
    names = " and ".join(_VALUE_NAMES[k] for k in made)
    by_hand = [f"Install it, with the Install button on OAuth & Permissions: {app_page(app_id, 'oauth')}"]
    if "webhook" in made:
        by_hand.append(f"Copy the webhook URL from Incoming Webhooks: {app_page(app_id, 'incoming-webhooks')}")
    tokens = [_VALUE_NAMES[k] for k in made if k != "webhook"]
    if tokens:
        by_hand.append(f"Copy {' and '.join(tokens)} from OAuth & Permissions")
    icon = f"Upload the icon (manifests have none) under Display Information: {app_page(app_id, 'general')}"
    if not missing_redirect(manifest, DEFAULT_PORT):
        outputs = " ".join(f"-o {k}=SINK" for k in made)
        return [
            "Next:",
            f"  1. `slck app install {outputs}` installs it and sends {names} where each -o says (`slck app install --help` lists the sinks).",
            "     Or by hand: " + "; then ".join(s[0].lower() + s[1:] for s in by_hand) + ".",
            f"  2. {icon}",
        ]
    return [
        "Next, by hand (no API for these):",
        *(f"  {k}. {step}" for k, step in enumerate([*by_hand, icon], 1)),
        f"Or add {redirect_uri(DEFAULT_PORT)} to the manifest's oauth_config.redirect_urls and `slck app apply`; then `slck app install` does the install and the copying.",
    ]


_SECRET_RE = re.compile(r"\S+")


@app_cli.command("creds")
@click.option("-a", "--app", help="App ID (default: the header line's).")
@click.option("-c", "--client-id", help="The app's client ID (not secret; default: asked for). Required with -s.")
@click.option("-s", "--stdin", "from_stdin", is_flag=True, help="Read the client secret from stdin (e.g. `pbpaste | slck app creds -s -c ID`), not a hidden prompt.")
@click.argument("manifest", required=False)
@_errors
def app_creds(app: str | None, client_id: str | None, from_stdin: bool, manifest: str | None):
    """Store APP's client ID and secret, which `slck app install` needs: for an app `create` didn't make.

    Both are on the app's Basic Information page. The secret is read from a hidden prompt or stdin, never argv, and
    never printed. Slack checks the client ID before it's stored; only `slck app install` can test the secret.
    """
    app_id = app if app is not None and manifest is None else _app_id(_manifest(manifest), app)
    if from_stdin and client_id is None:
        raise click.UsageError("-s reads the secret from stdin, so pass the client ID with -c")
    if client_id is None:
        client_id = click.prompt(f"Client ID (Basic Information: {app_page(app_id, 'general')})", err=True).strip()
    if not re.fullmatch(r"\d+\.\d+", client_id):
        raise click.ClickException(f"{client_id!r} doesn't look like a client ID (digits.digits)")
    secret = (sys.stdin.read() if from_stdin else click.prompt("Client secret", hide_input=True, err=True)).strip()
    if not _SECRET_RE.fullmatch(secret):
        raise click.ClickException(f"the client secret is {'empty' if not secret else 'not one word'} ({len(secret)} chars)")
    creds = AppCreds(client_id, secret)
    check_client_id(creds)
    CredStore().put(app_id, creds)
    click.echo(f"stored app {app_id}'s client ID and secret ({len(secret)} chars); Slack knows the client ID, and `slck app install` will test the secret")


@app_cli.command("install")
@click.option("-a", "--app", help="App ID (default: the header line's).")
@click.option("-B", "--no-browser", is_flag=True, help="Print the authorize URL, without opening a browser.")
@click.option("-o", "--output", "outputs", multiple=True, metavar="KIND=SINK", help="Where a value goes (repeatable): KIND webhook, bot or user; SINK clipboard, envrc:VAR[@FILE], gh:NAME[@OWNER/REPO] or wrangler:NAME.")
@click.option("-p", "--port", type=int, default=DEFAULT_PORT, show_default=True, help="The callback's port; the app must list http://localhost:PORT/callback as a redirect URL.")
@click.option("-T", "--team", help="Team ID (default: the header line's, else the only stored team).")
@click.argument("manifest", required=False)
@_errors
def app_install(app: str | None, no_browser: bool, outputs: tuple[str, ...], port: int, team: str | None, manifest: str | None):
    """Install the app through Slack's OAuth flow, and send what that makes where -o says: never to the terminal.

    An install makes, depending on the app's scopes, an incoming webhook URL (bot scope `incoming-webhook`), a bot
    token and a user token. Each `-o KIND=SINK` sends one: `clipboard` (to paste into a web form); `envrc:VAR[@FILE]`
    rewrites (or appends) `export VAR=…` in FILE (default ./.envrc) at mode 600; `gh:NAME[@OWNER/REPO]` and
    `wrangler:NAME` set a secret, with the value on stdin. Without -o, an app that makes one value sends it to the
    clipboard. A sink that fails gets its value copied to the clipboard instead.

    Needs the app's client ID and secret (kept by `create`, or `slck app creds`), and
    http://localhost:PORT/callback among the live app's redirect URLs. The browser opens Slack's authorize page
    (the URL is printed too, for a browser signed in to the workspace); Allow sends it back here.

    Each install with `incoming-webhook` adds a webhook for the channel picked; the earlier ones keep working, and
    stay listed on the app's Incoming Webhooks page. So installing again is also how one app posts to more channels.
    """
    mf = None if app is not None and manifest is None else _manifest(manifest)
    app_id = app if mf is None else _app_id(mf, app)
    creds = CredStore().get(app_id)
    wanted = parse_outputs(outputs)
    client, team_id = _client(_team(mf, team))
    live = client.export(app_id)
    lines = missing_redirect(live, port)
    if lines:
        raise click.ClickException("\n".join([
            f"app {app_id} doesn't list {redirect_uri(port)} as a redirect URL. Add it to the manifest:",
            *(f"  {line}" for line in lines),
            "then `slck app apply`",
        ]))
    plan = plan_outputs(wanted, install_outputs(live))
    for sinks in plan.values():
        for sink in sinks:
            sink.check()
    state = secrets.token_urlsafe(16)
    try:
        callback = Callback(port, state)
    except OSError as e:
        raise click.ClickException(f"can't listen on 127.0.0.1:{port} ({e.strerror}): free it, or pass -p with another port the app lists") from e
    with callback:
        url = authorize_url(creds.client_id, live, port, state, team_id)
        err(f"Allow the install in the browser (signed in to {team_id}); waiting on {redirect_uri(port)}:\n  {url}")
        if not no_browser:
            webbrowser.open(url)
        code = callback.wait()
    try:
        r = oauth_access(creds, code, redirect_uri(port))
    except SlackApiError as e:
        if e.code in ("bad_client_secret", "invalid_client_id"):
            raise click.ClickException(
                f"Slack refused app {app_id}'s stored client {'secret' if e.code == 'bad_client_secret' else 'ID'} ({e.code}): "
                f"store the right pair with `slck app creds -a {app_id}`, then run `slck app install` again"
            ) from e
        raise
    installed = Installed.parse(r)
    if installed.team_id != team_id:
        raise click.ClickException(
            f"Slack installed the app on {installed.team_id or 'an unnamed team'}, not {team_id}: nothing was kept. "
            "Sign the browser in to the right workspace, and run `slck app install` again"
        )
    click.echo(f"installed app {app_id} in {team_id}")
    click.echo("\n".join(deliver(installed, plan, app_id)))
    if installed.webhook is not None:
        click.echo(f"Each install adds a webhook; earlier ones keep working, listed on {app_page(app_id, 'incoming-webhooks')}")
    if any(s.type == "envrc" for sinks in plan.values() for s in sinks):
        click.echo("`direnv allow` to load the new .envrc")


@app_cli.command("create")
@click.option("-T", "--team", help="Team ID (default: the only stored team).")
@click.argument("manifest", required=False)
@_errors
def app_create(team: str | None, manifest: str | None):
    """Create an app from MANIFEST (default `slack-manifest.yml`), and write its header line."""
    mf = _manifest(manifest)
    if mf.header is not None:
        raise click.ClickException(
            f"{mf.path} already belongs to app {mf.header.app_id}: `slck app apply` updates it"
        )
    client, team_id = _client(team)
    try:
        app_id, creds = client.create(mf.manifest)
    except SlackApiError as e:
        if e.code != "invalid_manifest":
            raise
        _print_problems(problems(e))
        sys.exit(1)
    click.echo(f"created app {app_id} in {team_id}")
    CredStore().put(app_id, creds)
    click.echo("kept its client ID and secret, for `slck app install`")
    mf.path.write_text(with_header(mf.text, Header(app_id, team_id)))
    click.echo(f"wrote the header line to {mf.path}")
    click.echo("\n".join(next_steps(app_id, mf.manifest)))