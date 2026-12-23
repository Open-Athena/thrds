"""`thrds slack app …` (`slck app …`): Slack app manifests as code.

Library: `thrds/slack_app.py`; design: `specs/done/slack-app-manifests.md`.
"""
from __future__ import annotations

import sys
from collections.abc import Callable
from functools import wraps
from pathlib import Path

import click

from .slack import SlackApiError
from .slack_app import (
    DEFAULT_MANIFEST,
    HEADER_PREFIX,
    AppClient,
    Header,
    ManifestFile,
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
    token_names,
    with_header,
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
        except (NoToken, TokenDead, ValueError, FileNotFoundError, SlackApiError) as e:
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
    `delete` removes one. See `specs/done/slack-app-manifests.md`.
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
    lines = diff(client.export(app_id), mf.manifest, str(mf.path))
    if not lines:
        err(f"{mf.path}: app {app_id} already matches")
        return
    click.echo("".join(lines), nl=False)
    if dry_run:
        return
    if not yes:
        click.confirm(f"Update app {app_id} in {team_id}?", abort=True, err=True)
    permissions_updated = client.update(app_id, mf.manifest)
    click.echo(f"updated app {app_id}")
    if permissions_updated:
        click.echo("\n".join([
            "Scopes changed: the installed token lacks the new ones until the app is reinstalled.",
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
        app_id = client.create(mf.manifest)
    except SlackApiError as e:
        if e.code != "invalid_manifest":
            raise
        _print_problems(problems(e))
        sys.exit(1)
    click.echo(f"created app {app_id} in {team_id}")
    mf.path.write_text(with_header(mf.text, Header(app_id, team_id)))
    steps = [f"Install it, with the Install button on OAuth & Permissions: {app_page(app_id, 'oauth')}"]
    names = token_names(mf.manifest)
    if names:
        steps.append(f"Copy {' and '.join(f'the {n}' for n in names)} from that page")
    steps.append(f"Upload the icon (manifests have none) under Display Information: {app_page(app_id, 'general')}")
    click.echo("\n".join([
        f"wrote the header line to {mf.path}. Next, by hand (no API for these):",
        *(f"  {k}. {step}" for k, step in enumerate(steps, 1)),
    ]))
