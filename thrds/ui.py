"""`thrds ui [DIR]`: every session under a directory, in one viewer (`specs/done/viewer-editing.md`, Phase 4).

A session is a git repo whose root has a ``thrds.yml``. `find_sessions` walks ``DIR`` for them, skipping dot-dirs,
``node_modules`` and ``__pycache__``, and not descending into a session. The page at ``/`` lists them (``GET
/api/sessions``: each one's `summary`, most recently active first), and each opens in the version viewer under
``/s/<path>/``, with the endpoints `slck versions` serves at ``/`` (`thrds.versions_view.Site`). Walking a big tree
takes seconds, so it runs in the background and the list fills in as it goes; ``GET /api/sessions?rescan=1`` walks
again.

Each session's plans and pushes run in its own environment (`session_env`: its ``.envrc``, through direnv), so they
reach Slack with its workspace's token, as `slck` run in its directory would.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import webbrowser
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import unquote

import click
import yaml

from . import remotes as remotes_mod
from .plans import default_client
from .state import LEGACY_STATE_PATH, PROD_REMOTE, STATE_PATH, SessionState
from .threadfile import thread_files
from .tracking import STAGING
from .versions import open_session, worktree_paths
from .versions_view import DIST_DIR, LOOPBACK, Handler, Site, run_push

# `slck versions`' 3079, plus one.
DEFAULT_PORT = 3080

#: Directories `find_sessions` doesn't enter, besides dot-dirs.
SKIP_DIRS = frozenset({'node_modules', '__pycache__'})

Env = Callable[[Path], dict[str, str]]


def err(*msg) -> None:
    print(*msg, file=sys.stderr)


def find_sessions(root: Path) -> Iterator[Path]:
    """The sessions under ``root`` (``root`` itself, if it is one), in walk order: directories with a ``thrds.yml``
    (or a legacy ``thrds.json``). Doesn't enter dot-dirs, `SKIP_DIRS`, or a session (its subdirectories are its
    own)."""
    for d, dirs, files in os.walk(root):
        if STATE_PATH.name in files or LEGACY_STATE_PATH.name in files:
            dirs.clear()
            yield Path(d)
            continue
        dirs[:] = sorted(x for x in dirs if not x.startswith('.') and x not in SKIP_DIRS)


def rel_path(root: Path, d: Path) -> str:
    """``d``'s address under ``root``: its path below it, or its name when it is ``root``."""
    return d.name if d == root else d.relative_to(root).as_posix()


def _git(d: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(['git', '--no-optional-locks', *args], cwd=d, capture_output=True, text=True)


def _threads(d: Path, state: SessionState) -> list[dict]:
    """A per-thread Slack session's threads, in file order, then any the state has without a file: each one's file,
    slug, lifecycle state, the staging-role remotes it's posted to (``staged``), and its link where it was posted."""
    roles = {name: r.role for name, r in remotes_mod.resolve(state).items()}
    files = {tf.slug: tf.name for tf in thread_files(d)}
    out = []
    for slug in [*files, *(s for s in state.threads if s not in files)]:
        entry = state.threads.get(slug)
        pointers = entry.remotes if entry is not None else {}
        prod = pointers.get(PROD_REMOTE)
        out.append({
            'file': files.get(slug),
            'slug': slug,
            'state': entry.state if entry is not None else 'draft',
            'staged': [name for name, p in pointers.items() if p.ts is not None and roles.get(name) == STAGING],
            'url': prod.url if prod is not None else None,
        })
    return out


def summary(root: Path, d: Path) -> dict:
    """What the list shows of the session at ``d``: its address and name, its kind (``platform``), when it last
    changed (``time``: its newest commit; ``edited``: its newest uncommitted session file, if any), its threads (a
    Slack session's, `_threads`) or its one doc (other kinds, and a Slack session on the legacy one-doc layout), whether
    that doc is posted (where the state records it), and ``error``: why it can't be opened, or its state can't be
    read."""
    out: dict = {
        'path': rel_path(root, d), 'name': d.name, 'kind': None, 'time': None, 'edited': None,
        'threads': [], 'doc': None, 'posted': None, 'error': None,
    }
    try:
        state = SessionState.load(d)
    except (OSError, ValueError, TypeError, yaml.YAMLError) as e:
        # A state file this version can't read: listed with why, like a session without history.
        return {**out, 'error': f'unreadable {STATE_PATH}: {e}'}
    out['kind'] = state.platform
    try:
        if state.platform == 'slack' and not state.is_legacy:
            out['threads'] = _threads(d, state)
        else:
            out['doc'] = state.doc_path
            out['posted'] = {
                'discord': state.discord_op_id is not None,
                'mastodon': state.mastodon_op_id is not None,
            }.get(state.platform)
    except ValueError as e:
        # Two files with one slug, or a remotes section `resolve` refuses: the CLI refuses the session too.
        return {**out, 'error': str(e)}
    if not (d / '.git').exists():
        return {**out, 'error': 'not a git repo: no history to show'}
    log = _git(d, 'log', '-1', '--format=%ct')
    if log.returncode != 0:
        return {**out, 'error': 'no commits yet'}
    out['time'] = int(log.stdout.strip())
    mtimes = [(d / p).stat().st_mtime for p in worktree_paths(d) if (d / p).is_file()]
    out['edited'] = int(max(mtimes)) if mtimes else None
    return out


def _tilde(path: Path) -> str:
    """``path``, with ``~`` for the home dir it's under."""
    home = Path.home()
    if path == home:
        return '~'
    return f'~/{path.relative_to(home).as_posix()}' if path.is_relative_to(home) else str(path)


def _activity(s: dict) -> int:
    return max(s['time'] or 0, s['edited'] or 0)


def session_env(repo: Path) -> dict[str, str]:
    """The environment a shell in ``repo`` has: this process's, with what direnv's ``.envrc`` there changes applied
    (`direnv export json`). Without direnv, or when it refuses (an ``.envrc`` not allowed), this process's, and the
    reason on stderr."""
    env = dict(os.environ)
    try:
        r = subprocess.run(['direnv', 'export', 'json'], cwd=repo, capture_output=True, text=True, timeout=60)
    except FileNotFoundError:
        return env
    if r.returncode != 0:
        err(f'{repo}: direnv: {r.stderr.strip().splitlines()[-1] if r.stderr.strip() else f"exit {r.returncode}"}')
        return env
    if r.stdout.strip():
        for k, v in json.loads(r.stdout).items():
            if v is None:
                env.pop(k, None)
            else:
                env[k] = v
    return env


class SessionIndex:
    """The sessions under ``root``, as the last walk found them (and, during one, what it has found so far), and a
    `Site` for each one opened, in the environment ``env`` gives it. ``send`` allows each page's writes."""

    def __init__(self, root: Path, *, send: bool, env: Env = session_env):
        self.root = root
        self.send = send
        self.env = env
        self._lock = threading.Lock()
        self._paths: list[Path] = []
        self._found: list[Path] = []
        self._scanning = False
        self._sites: dict[Path, Site] = {}

    def scan(self, background: bool = True) -> None:
        """Walk ``root`` again (in a thread, unless not ``background``); a no-op while a walk runs."""
        with self._lock:
            if self._scanning:
                return
            self._scanning = True
            self._found = []

        def walk() -> None:
            try:
                for d in find_sessions(self.root):
                    with self._lock:
                        self._found.append(d)
            finally:
                with self._lock:
                    self._paths, self._found, self._scanning = self._found, [], False

        if background:
            threading.Thread(target=walk, daemon=True).start()
        else:
            walk()

    def paths(self) -> list[Path]:
        """The sessions known now: the last walk's, and the current one's so far."""
        with self._lock:
            return list(dict.fromkeys([*self._paths, *self._found]))

    def listing(self) -> dict:
        """``GET /api/sessions``: ``root`` (``~`` for the home dir), whether a walk is running, and each session's
        `summary`, most recently active first."""
        with self._lock:
            scanning = self._scanning
        paths = self.paths()
        with ThreadPoolExecutor(8) as pool:
            sessions = list(pool.map(lambda d: summary(self.root, d), paths))
        return {
            'root': _tilde(self.root),
            'scanning': scanning,
            'sessions': sorted(sessions, key=lambda s: (-_activity(s), s['path'])),
        }

    def site(self, path: str) -> tuple[Site, str] | None:
        """The session a request ``path`` (``/s/<session>/<rest>``, percent-encoded) addresses, and ``<rest>``
        (``""`` for ``/s/<session>`` itself)."""
        if not path.startswith('/s/'):
            return None
        segs = path[len('/s/'):].split('/')
        known = {rel_path(self.root, d): d for d in self.paths()}
        for i in range(len(segs), 0, -1):
            d = known.get('/'.join(unquote(s) for s in segs[:i]))
            if d is not None:
                return self._site(d), '/'.join(['', *segs[i:]]) if i < len(segs) else ''
        return None

    def _site(self, d: Path) -> Site:
        with self._lock:
            site = self._sites.get(d)
            if site is None:
                env = self.env
                site = self._sites[d] = Site(
                    open_session(d), d.name,
                    slack_client=lambda: default_client(env(d)),
                    send=self.send,
                    push_runner=lambda repo, remote: run_push(repo, remote, env(repo)),
                )
            return site

    def close(self) -> None:
        with self._lock:
            for site in self._sites.values():
                site.session.close()
            self._sites = {}


def make_ui_handler(index: SessionIndex, dist_dir: Path = DIST_DIR) -> type[Handler]:
    """`thrds ui`'s handler: the list at ``/`` (``sessions.html``, and ``GET /api/sessions``), and each session's
    viewer under ``/s/<path>/``."""

    class Ui(Handler):
        def site(self, path: str) -> tuple[Site, str] | None:
            return index.site(path)

        def get(self, path: str, query: str, q: dict[str, str]) -> None:
            if path == '/api/sessions':
                if q.get('rescan'):
                    index.scan()
                self._json(200, index.listing())
                return
            if not path.startswith('/s/'):
                self._static(path, 'sessions.html')
                return
            hit = index.site(path)
            if hit is not None and hit[1] == '':
                # The page's own URLs (its base, its assets' relatives) need the trailing slash.
                self.send_response(301)
                self.send_header('Location', f'{path}/{f"?{query}" if query else ""}')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            super().get(path, query, q)

    Ui.dist_dir = dist_dir
    return Ui


@click.command('ui')
@click.option('-e', '--edit', is_flag=True, help="Let the pages write (edit thread files, push to your self-DM staging) when serving another address than localhost, where they always may.")
@click.option('-H', '--host', default='127.0.0.1', show_default=True, help='Address to listen on; a tailnet IP (or 0.0.0.0) serves other devices too.')
@click.option('-O', '--no-open', is_flag=True, help='Print the URL; do not open a browser.')
@click.option('-p', '--port', type=int, default=None, help=f'Port to serve on (default {DEFAULT_PORT}; 0 picks a free one).')
@click.argument('dir', type=click.Path(exists=True, file_okay=False, path_type=Path), default='.')
def ui_cmd(edit: bool, host: str, no_open: bool, port: int | None, dir: Path):
    """Every session under DIR (default: here), in one viewer.

    Lists each session (a git repo with a ``thrds.yml``) with its kind, its threads and their states, most recently
    active first; each opens in the version viewer (`slck versions`). Plans and pushes run with the session's own
    ``.envrc`` (through direnv), so each reaches its workspace. On localhost (or with ``-e``), the pages can edit and
    push, as `slck versions`' can.
    """
    from http.server import ThreadingHTTPServer

    root = dir.resolve()
    index = SessionIndex(root, send=edit or host in LOOPBACK)
    port = DEFAULT_PORT if port is None else port
    try:
        httpd = ThreadingHTTPServer((host, port), make_ui_handler(index))
    except OSError as e:
        raise click.ClickException(
            f'port {port} unavailable ({e.strerror}): another server running? `kill-port {port}` or pass -p.'
        )
    index.scan()
    url = f'http://{host}:{httpd.server_address[1]}/'
    err(f'Serving the sessions under {root} at {url} (ctrl-c to stop)')
    if not no_open:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        err('stopped')
    finally:
        index.close()
