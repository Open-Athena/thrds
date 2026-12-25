"""`thrds <platform> versions` (`slck versions`): a session's history, rendered (`specs/version-viewer.md`).

- ``versions``: serve the viewer (timeline, rendered and side-by-side diffs, raw line diffs, per-message history).
- ``versions log``: the timeline as text, one revision per line with its summary.
- ``versions diff [A] [B]``: the semantic diff as text, with git's word-diff marks (``[-old-]{+new+}``).

Reads only the session's git repo (the working directory's), so it works in every session kind, gist-mirrored or
not. ``log`` and ``diff`` run the diff engine (TS, vendored with the viewer) through ``node``.
"""
from __future__ import annotations

import json
import subprocess
import sys
import webbrowser
from datetime import datetime
from pathlib import Path

import click
import yaml

from .versions import Session, VersionsError, engine, has_commits, raw_json


def err(*msg) -> None:
    print(*msg, file=sys.stderr)


def _engine(session: Session, name: str, *args: str) -> str:
    try:
        return engine(raw_json(session, name), *args)
    except VersionsError as e:
        raise click.ClickException(str(e))
    finally:
        session.close()


def _session() -> tuple[Session, str]:
    """The session repo at (or above) the working directory, and its name. A session whose ``thrds.yml`` isn't
    tracked (capture) names its doc there."""
    r = subprocess.run(['git', 'rev-parse', '--show-toplevel'], capture_output=True, text=True)
    if r.returncode != 0:
        raise click.ClickException('not in a session repo (no git repo here)')
    root = Path(r.stdout.strip())
    if not has_commits(root):
        raise click.ClickException(f'{root} has no commits yet')
    doc_hint = None
    state = root / 'thrds.yml'
    if state.exists():
        data = yaml.safe_load(state.read_text())
        if isinstance(data, dict):
            doc_hint = data.get('doc_path')
    return Session(root, doc_hint=doc_hint), root.name


def _rev(session: Session, rev: str) -> str:
    if rev.startswith('-'):
        raise click.BadParameter(f'not a revision: {rev!r}')
    r = subprocess.run(
        ['git', 'rev-parse', '--verify', '--quiet', f'{rev}^{{commit}}'], cwd=session.repo, capture_output=True, text=True,
    )
    if r.returncode != 0:
        raise click.BadParameter(f'no commit {rev!r}')
    return r.stdout.strip()


@click.group('versions', invoke_without_command=True)
@click.option('-e', '--edit', is_flag=True, help="Let the page write (edit thread files, push to your self-DM staging) when serving another address than localhost, where it always may.")
@click.option('-H', '--host', default='127.0.0.1', show_default=True, help='Address to listen on; a tailnet IP (or 0.0.0.0) serves other devices too.')
@click.option('-O', '--no-open', is_flag=True, help='Print the URL; do not open a browser.')
@click.option('-p', '--port', type=int, default=None, help='Port to serve on (default 3079; 0 picks a free one).')
@click.pass_context
def versions_cli(
    ctx: click.Context,
    edit: bool,
    host: str,
    no_open: bool,
    port: int | None,
):
    """Browse this session's history: every revision, rendered as Slack shows it, with what changed.

    Without a subcommand, serves the viewer, on localhost unless ``-H`` names another address. It follows new commits
    as they land, so it can stay open while an agent iterates. On localhost (or with ``-e``), the page can edit the
    newest version's messages (writing the thread files, uncommitted), and push a Slack session staged in your self-DM
    there, after reading its plan.
    """
    if ctx.invoked_subcommand is not None:
        return
    from .versions_view import DEFAULT_PORT, serve

    session, name = _session()
    port = DEFAULT_PORT if port is None else port
    try:
        httpd = serve(session, name, port, host=host, send=True if edit else None)
    except OSError as e:
        raise click.ClickException(
            f'port {port} unavailable ({e.strerror}): another server running? `kill-port {port}` or pass -p.'
        )
    url = f'http://{host}:{httpd.server_address[1]}/'
    err(f'Serving {name} history at {url} (ctrl-c to stop)')
    if not no_open:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        err('stopped')
    finally:
        session.close()


@versions_cli.command('log')
@click.option('-j', '--json', 'as_json', is_flag=True, help='Emit the timeline as JSON.')
@click.option('-n', '--limit', type=int, default=None, help='Show only the newest N revisions.')
def versions_log(as_json: bool, limit: int | None):
    """The timeline, newest first: short sha, date, kind, summary and refs."""
    timeline = json.loads(_engine(*_session(), 'timeline'))[:limit]
    if as_json:
        click.echo(json.dumps(timeline, indent=2, ensure_ascii=False))
        return
    for r in timeline:
        when = datetime.fromtimestamp(r['time']).strftime('%Y-%m-%d %H:%M')
        refs = f"  ({', '.join(r['refs'])})" if r['refs'] else ''
        click.echo(f"{r['sha'][:7]}  {when}  {r['kind']:<8} {r['summary']}{refs}")


@versions_cli.command('diff')
@click.option('-f', '--full', is_flag=True, help='Show unchanged threads, messages and blocks too (the JSON always has them).')
@click.option('-j', '--json', 'as_json', is_flag=True, help='Emit the diff as JSON.')
@click.option('-w', '--ws', is_flag=True, help='Count whitespace-only changes.')
@click.argument('revs', nargs=-1)
def versions_diff(full: bool, as_json: bool, ws: bool, revs: tuple[str, ...]):
    """What changed between two revisions, thread by thread and message by message.

    No REVS: the last commit (HEAD against its parent). One: that commit against its parent, or ``A..B``. Two: A
    against B.
    """
    if len(revs) == 1 and '..' in revs[0]:
        revs = tuple(revs[0].split('..', 1))
    if len(revs) > 2:
        raise click.UsageError('give at most two revisions')
    session, name = _session()
    try:
        shas = [_rev(session, r) for r in (revs if len(revs) == 2 else [revs[-1] if revs else 'HEAD'])]
    except click.BadParameter:
        session.close()
        raise
    flags = [*(['--ws'] if ws else []), *([] if as_json else ['--text', *(['--full'] if full else [])])]
    click.echo(_engine(session, name, 'diff', *flags, *shas), nl=False)
