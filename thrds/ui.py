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

import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import webbrowser
from collections.abc import Callable, Iterator, Mapping
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import unquote

import click
import yaml

from . import remotes as remotes_mod
from ._http import TransportError
from .plans import PlansUnavailable, default_client
from .remotes import Remote
from .slack import SlackApiError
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
#: What the list asks Slack, in a session's environment: its workspace's address, and some channels' names.
Lookup = Callable[[Mapping[str, str], list[str]], 'tuple[str | None, dict[str, str]]']

#: A commit, as `_history` reads it: its time, subject, and the files it touched.
Commit = tuple[int, str, list[str]]

_PUSH_RE = re.compile(r'^thrds: push (\S+)$')
_PROMOTE_RE = re.compile(r'^thrds: promote (\S+) → ')
_GIST_RE = re.compile(r'^thrds: (?:capture (?:push|update)|init )')
_SLACK_BASE_RE = re.compile(r'^(https://[^/]+)/archives/')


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


def _history(d: Path) -> list[Commit] | None:
    """``d``'s commits, newest first, or None when it has none."""
    r = _git(d, 'log', '--no-renames', '--name-only', '--format=%x01%ct%x02%s')
    if r.returncode != 0:
        return None
    out = []
    for chunk in r.stdout.split('\x01')[1:]:
        head, _, files = chunk.partition('\n')
        ct, _, subject = head.partition('\x02')
        out.append((int(ct), subject, [f for f in files.split('\n') if f]))
    return out


def _last_touch(history: list[Commit], file: str) -> int | None:
    return next((t for t, _, files in history if file in files), None)


def _pushes(history: list[Commit], capture: bool = False) -> tuple[dict[str, int], dict[str, int]]:
    """When each remote was last pushed to (``thrds: push <remote>``; a promote counts for ``prod``, and a ``capture``
    session's own commits for its ``gist``), and each thread last promoted."""
    remotes: dict[str, int] = {}
    promoted: dict[str, int] = {}
    for t, subject, _ in history:
        if m := _PUSH_RE.match(subject):
            remotes.setdefault(m[1], t)
        elif m := _PROMOTE_RE.match(subject):
            remotes.setdefault(PROD_REMOTE, t)
            promoted.setdefault(m[1], t)
        elif capture and _GIST_RE.match(subject):
            remotes.setdefault('gist', t)
    return remotes, promoted


def slack_base(state: SessionState) -> str | None:
    """The Slack workspace's address (``https://<team>.slack.com``), from a permalink the state stored, if any."""
    for entry in state.threads.values():
        for p in entry.remotes.values():
            if p.url is not None and (m := _SLACK_BASE_RE.match(p.url)):
                return m[1]
    return None


def _where(state: SessionState, remote: Remote, channel: str, names: Mapping[str, str]) -> str:
    """How the list names ``channel``: ``self-DM`` for the session's staging DM (the token owner's), ``DM`` for another,
    else ``#name`` (from ``names``; a staging channel thrds made, by the name it gave it), else its id."""
    if channel.startswith('D'):
        return 'self-DM' if channel == state.staging_channel else 'DM'
    name = names.get(channel)
    if name is None and remote.role == STAGING and channel == state.staging_channel and state.staging_kind is None:
        try:
            name = state.staging_channel_name()
        except ValueError:
            # A session with neither a slug nor a doc to name its channel after: its id it is.
            pass
    return f'#{name}' if name is not None else channel


def _message_url(base: str | None, channel: str, ts: str) -> str | None:
    return None if base is None else f'{base}/archives/{channel}/p{ts.replace(".", "")}'


def _threads(
    d: Path,
    state: SessionState,
    history: list[Commit],
    dirty: dict[str, int],
    base: str | None,
    names: Mapping[str, str],
) -> list[dict]:
    """A per-thread Slack session's threads, in file order, then any the state has without a file: each one's file,
    slug, lifecycle state, when its file last changed (``changed``: its newest commit; ``edited``: uncommitted, if it
    is), and its ``places``: each remote it's in, named where (`_where`), linked (its stored permalink, else one made
    from the workspace's address, ``base``), and when that remote last got a push (for a promoted thread, its
    promote)."""
    resolved = remotes_mod.resolve(state)
    files = {tf.slug: tf.name for tf in thread_files(d)}
    pushed, promoted = _pushes(history)
    out = []
    for slug in [*files, *(s for s in state.threads if s not in files)]:
        entry = state.threads.get(slug)
        file = files.get(slug)
        places = []
        for name, p in (entry.remotes if entry is not None else {}).items():
            remote = resolved.get(name)
            channel = p.channel or (remote.channel if remote is not None else None)
            if p.ts is None or remote is None or channel is None:
                continue
            places.append({
                'remote': name,
                'role': remote.role,
                'where': _where(state, remote, channel, names),
                'url': p.url or _message_url(base, channel, p.ts),
                'pushed': promoted.get(slug, pushed.get(name)) if remote.role == PROD_REMOTE else pushed.get(name),
            })
        out.append({
            'file': file,
            'slug': slug,
            'state': entry.state if entry is not None else 'draft',
            'changed': _last_touch(history, file) if file is not None else None,
            'edited': dirty.get(file) if file is not None else None,
            'places': places,
        })
    return out


def _slack_link(state: SessionState, threads: list[dict], base: str | None, names: Mapping[str, str]) -> dict | None:
    """Where a Slack session's logo goes: its one thread (where it's posted, else where it's staged); else the channel
    its threads are all posted in, else the staging channel they share."""
    placed = [t for t in threads if t['places']]
    if len(placed) == 1:
        places = placed[0]['places']
        p = next((p for p in places if p['role'] == PROD_REMOTE), places[0])
        if p['url'] is not None:
            return {'url': p['url'], 'what': f'the thread in {_place_name(p["where"])}'}
    if len(placed) < 2 or base is None:
        return None
    resolved = remotes_mod.resolve(state)
    prod = {
        p.channel
        for t in placed if (e := state.threads.get(t['slug'])) is not None
        for name, p in e.remotes.items()
        if p.ts is not None and p.channel is not None and (r := resolved.get(name)) is not None and r.role == PROD_REMOTE
    }
    if len(prod) == 1 and all(any(p['role'] == PROD_REMOTE for p in t['places']) for t in placed):
        [channel] = prod
        where = _where(state, resolved[PROD_REMOTE], channel, names)
        return {'url': f'{base}/archives/{channel}', 'what': f'{_place_name(where)}, where its threads are posted'}
    if state.staging_channel is not None:
        where = _where(state, resolved[STAGING], state.staging_channel, names)
        return {'url': f'{base}/archives/{state.staging_channel}', 'what': f'{_place_name(where)}, where its threads are staged'}
    return None


def _place_name(where: str) -> str:
    return 'your self-DM' if where == 'self-DM' else where


def _doc_link(state: SessionState) -> dict | None:
    """Where a one-doc session's logo goes: its Discord post, else its gist."""
    if state.platform == 'discord' and None not in (state.discord_guild_id, state.discord_op_id):
        channel = state.discord_channel_id
        if channel is not None:
            return {
                'url': f'https://discord.com/channels/{state.discord_guild_id}/{channel}/{state.discord_op_id}',
                'what': 'the post',
            }
    if state.gist_id is not None:
        return {'url': f'https://gist.github.com/{state.gist_id}', 'what': 'the gist'}
    return None


def summary(root: Path, d: Path, workspace: str | None = None, names: Mapping[str, str] | None = None) -> dict:
    """What the list shows of the session at ``d``: its address and name, its kind (``platform``), when it last
    changed (``time``: its newest commit; ``changed``: its newest commit to a thread file or doc; ``edited``: its newest
    uncommitted session file, if any), when each remote last got a push (``pushed``), where its logo links (``link``),
    its threads (a Slack session's, `_threads`) or its one doc (other kinds, and a Slack session on the legacy one-doc
    layout), whether that doc is posted (where the state records it), and ``error``: why it can't be opened, or its
    state can't be read. ``workspace``: the Slack workspace's address, for links to messages the state has no
    permalink for (staging's), when it stored none; ``names``: channels' names the state doesn't cache."""
    out: dict = {
        'path': rel_path(root, d), 'name': d.name, 'kind': None, 'time': None, 'changed': None, 'edited': None,
        'pushed': {}, 'link': None, 'threads': [], 'doc': None, 'posted': None, 'error': None,
    }
    try:
        state = SessionState.load(d)
    except (OSError, ValueError, TypeError, yaml.YAMLError) as e:
        # A state file this version can't read: listed with why, like a session without history.
        return {**out, 'error': f'unreadable {STATE_PATH}: {e}'}
    out['kind'] = state.platform
    history = _history(d) if (d / '.git').exists() else None
    dirty = {p: int((d / p).stat().st_mtime) for p in worktree_paths(d) if (d / p).is_file()} if history else {}
    try:
        if state.platform == 'slack' and not state.is_legacy:
            base = slack_base(state) or workspace
            all_names = {**state.channel_names, **(names or {})}
            out['threads'] = _threads(d, state, history or [], dirty, base, all_names)
            out['link'] = _slack_link(state, out['threads'], base, all_names)
        else:
            out['doc'] = state.doc_path
            out['posted'] = {
                'discord': state.discord_op_id is not None,
                'mastodon': state.mastodon_op_id is not None,
            }.get(state.platform)
            out['link'] = _doc_link(state)
    except ValueError as e:
        # Two files with one slug, or a remotes section `resolve` refuses: the CLI refuses the session too.
        return {**out, 'error': str(e)}
    if not (d / '.git').exists():
        return {**out, 'error': 'not a git repo: no history to show'}
    if history is None:
        return {**out, 'error': 'no commits yet'}
    out['time'] = history[0][0]
    content = [t['file'] for t in out['threads'] if t['file'] is not None] or ([out['doc']] if out['doc'] else [])
    out['changed'] = max((t for f in content if (t := _last_touch(history, f)) is not None), default=None)
    out['edited'] = max(dirty.values(), default=None)
    out['pushed'] = _pushes(history, capture=state.platform == 'capture')[0]
    return out


def wanted_from_slack(d: Path) -> tuple[bool, list[str]]:
    """What the list needs from Slack for the session at ``d``, a per-thread Slack session: whether its workspace's
    address (it has something in Slack, and no stored permalink to read the address off), and which channels' names
    (those its threads are in that its state has no name for; DMs have none)."""
    try:
        state = SessionState.load(d)
        if state.platform != 'slack' or state.is_legacy:
            return False, []
        resolved = remotes_mod.resolve(state)
    except (OSError, ValueError, TypeError, yaml.YAMLError):
        return False, []
    channels = []
    for entry in state.threads.values():
        for name, p in entry.remotes.items():
            remote = resolved.get(name)
            channel = p.channel or (remote.channel if remote is not None else None)
            if p.ts is not None and channel is not None and not channel.startswith('D') and channel not in state.channel_names:
                channels.append(channel)
    placed = state.staging_channel is not None or any(p.ts is not None for e in state.threads.values() for p in e.remotes.values())
    return placed and slack_base(state) is None, list(dict.fromkeys(channels))


def slack_lookup(env: Mapping[str, str], channels: list[str]) -> tuple[str | None, dict[str, str]]:
    """What the list asks Slack in a session's environment ``env``: its workspace's address (``auth.test``'s ``url``),
    and ``channels``' names (``conversations.info``, each). Without a token, nothing; what Slack refuses is left out
    (the reason on stderr)."""
    try:
        client = default_client(env)
    except PlansUnavailable:
        return None, {}
    try:
        url = client._request('auth.test')['url'].rstrip('/')
    except (SlackApiError, TransportError, OSError, KeyError) as e:
        err(f'auth.test: {e}')
        url = None
    names = {}
    for channel in channels:
        try:
            name = (client._request('conversations.info', {'channel': channel}).get('channel') or {}).get('name')
        except (SlackApiError, TransportError, OSError) as e:
            err(f'conversations.info {channel}: {e}')
            continue
        if name:
            names[channel] = name
    return url, names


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
    `Site` for each one opened, in the environment ``env`` gives it. ``send`` allows each page's writes. ``lookup``
    asks Slack what the list needs that a session's state doesn't have (`wanted_from_slack`; `slack_lookup`): after
    each walk, for the sessions it hasn't asked for yet, once per token for the workspace's address and once per
    token and channel for a name."""

    def __init__(self, root: Path, *, send: bool, env: Env = session_env, lookup: Lookup = slack_lookup):
        self.root = root
        self.send = send
        self.env = env
        self.lookup = lookup
        self._lock = threading.Lock()
        self._paths: list[Path] = []
        self._found: list[Path] = []
        self._scanning = False
        self._sites: dict[Path, Site] = {}
        # Per session: the workspace's address and the channel names the list was given.
        self._looked_up: dict[Path, tuple[str | None, dict[str, str]]] = {}
        # Per token (by its hash): its workspace's address, the names Slack gave, and the channels asked about; and a
        # lock, so sessions sharing a token ask once.
        self._by_token: dict[str, tuple[str | None, dict[str, str], set[str]]] = {}
        self._token_locks: dict[str, threading.Lock] = {}

    def scan(self, background: bool = True) -> None:
        """Walk ``root`` again (in a thread, unless not ``background``), then ask Slack for what the list needs of
        the sessions it hasn't asked for yet; a no-op while a walk runs."""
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
                with self._lock:
                    todo = [d for d in self._found if d not in self._looked_up]
                with ThreadPoolExecutor(8) as pool:
                    list(pool.map(self._ask_slack, todo))
            finally:
                with self._lock:
                    self._paths, self._found, self._scanning = self._found, [], False

        if background:
            threading.Thread(target=walk, daemon=True).start()
        else:
            walk()

    def _ask_slack(self, d: Path) -> None:
        from .cli import SLACK_TOKEN_ENV, SLACK_TOKEN_ENV_DEPRECATED
        url_wanted, channels = wanted_from_slack(d)
        if not url_wanted and not channels:
            return
        env = self.env(d)
        token = env.get(SLACK_TOKEN_ENV) or env.get(SLACK_TOKEN_ENV_DEPRECATED)
        if not token:
            found: tuple[str | None, dict[str, str]] = (None, {})
        else:
            key = hashlib.sha256(token.encode()).hexdigest()
            with self._lock:
                token_lock = self._token_locks.setdefault(key, threading.Lock())
            with token_lock:
                known = self._by_token.get(key)
                if known is None:
                    url, names = self.lookup(env, channels)
                    known = (url, names, set(channels))
                elif missing := [c for c in channels if c not in known[2]]:
                    _, more = self.lookup(env, missing)
                    known = (known[0], {**known[1], **more}, known[2] | set(missing))
                self._by_token[key] = known
            found = (known[0], {c: known[1][c] for c in channels if c in known[1]})
        with self._lock:
            self._looked_up[d] = found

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
        with self._lock:
            looked_up = dict(self._looked_up)
        with ThreadPoolExecutor(8) as pool:
            sessions = list(pool.map(lambda d: summary(self.root, d, *looked_up.get(d, (None, None))), paths))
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
