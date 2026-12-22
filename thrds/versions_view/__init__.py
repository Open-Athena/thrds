"""HTTP plumbing for `slck versions`: the version viewer over a session repo (`specs/version-viewer.md`).

Endpoints, all read-only:

- ``GET /``, ``GET /<asset>``: the vendored ``dist/`` (built from the `ts` branch's ``src/version-view/``; see
  ``BUNDLE_PROVENANCE``).
- ``GET /api/revisions``: ``{"session", "revisions": [{sha, parent, time, author, message, kind, refs, summary}]}``,
  newest first.
- ``GET /api/snapshot/<sha>``: ``{"sha", "layout", "threads", "emoji"}``, every block rendered unchanged.
- ``GET /api/messages/<sha>``: ``{"sha", "platform", "me", "emoji", "unicode", "threads": [{slug, file, state, target,
  messages: [{md, sender, icon, ids, payload}]}]}``, each message as stored and, on a Slack session, as `post` would
  send it (`messages_json`).
- ``GET /api/diff?b=<sha>[&a=<sha>][&ws=1]``: `thrds.versions.diff` (``a`` defaults to ``b``'s first parent).
- ``GET /api/lines?b=<sha>[&a=<sha>]``: ``{"files": [{a, b, patch}]}``, the raw per-file unified diffs.
- ``GET /api/history?sha=<sha>&slug=<slug>&i=<index>``: ``{"versions": […]}``, one message's versions.
- ``GET /api/blob/<sha>/<file>``: a file at a commit (custom emoji, local images).
- ``GET /api/raw``: the whole history as the page's TS engine reads it (`raw_json`), which then computes everything
  above in the browser. Its ``ETag`` is the timeline's, so polling it costs a 304 until a commit or ref moves.

Everything addressed by sha is immutable, so those responses may be cached forever. Bound to 127.0.0.1 unless the
caller names another address.
"""
from __future__ import annotations

import hashlib
import json
import mimetypes
import re
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import emoji as emoji_lib

from ..reactions import split as split_reactions
from ..slack import SlackClient
from ..versions import Session, VersionsError, diff, resolve, revisions

# The preview server's 3077 and `rewrite review`'s 3078, plus one.
DEFAULT_PORT = 3079

DIST_DIR = Path(__file__).parent / "dist"

_CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
}

_IMMUTABLE = "public, max-age=31536000, immutable"


def snapshot_json(session: Session, sha: str) -> dict:
    """The snapshot at ``sha`` in the diff's shape, every thread, message and block unchanged."""
    snap = session.snapshot(sha)
    d = diff(snap, snap)
    return {"sha": sha, "layout": snap.layout, "threads": d["threads"], "emoji": d["emoji"]}


_EMOJI_NAME = re.compile(r":([a-z0-9_+'-]+):")


def _emoji_names(o: object) -> set[str]:
    """The emoji ``o`` (a payload) names: ``emoji`` elements, and ``:name:`` in its text."""
    if isinstance(o, dict):
        own = {o['name']} if o.get('type') == 'emoji' and isinstance(o.get('name'), str) else set()
        return own.union(*(_emoji_names(v) for v in o.values()))
    if isinstance(o, list):
        return set().union(*(_emoji_names(v) for v in o))
    return set(_EMOJI_NAME.findall(o)) if isinstance(o, str) else set()


def _split_reactions(md: str) -> tuple[str, list[str]]:
    """``md`` without its reactions line (`thrds.reactions`), and the reactions it lists. A line naming something
    that isn't an emoji stays in the body, as `push` would refuse it."""
    try:
        body, names = split_reactions(md)
    except ValueError:
        return md, []
    return body, list(names or ())


def _git_user(repo: Path) -> str | None:
    r = subprocess.run(['git', 'config', 'user.name'], cwd=repo, capture_output=True, text=True)
    return r.stdout.strip() or None


def raw_revisions(session: Session) -> list[dict]:
    """The commits reachable from ``HEAD``, newest first, as the TS engine's ``RawRevision``s."""
    return [
        {'sha': r.sha, 'parent': r.parent, 'time': r.time, 'author': r.author, 'message': r.message, 'refs': list(r.refs)}
        for r in revisions(session.repo)
    ]


def raw_etag(name: str, session: Session, revs: list[dict]) -> str:
    """What `raw_json` is a function of: the commits and their refs (trees and blobs follow from the shas)."""
    key = json.dumps([name, session.doc_hint, revs], sort_keys=True).encode()
    return f'"{hashlib.sha1(key).hexdigest()}"'


def raw_json(session: Session, name: str, revs: list[dict] | None = None) -> dict:
    """The session's history as the viewer's TS engine reads it (``memorySource``): ``revisions`` (`raw_revisions`),
    ``trees`` (commit sha → file name → blob id) and ``blobs`` (blob id → text), plus ``session``, ``me`` (the repo's
    git ``user.name``) and ``docHint``.

    A blob with a NUL byte is binary (an image): it goes as Latin-1, one character per byte, so the engine's NUL test
    and its byte-wise rename scores see the bytes themselves. Other blobs are UTF-8.
    """
    revs = raw_revisions(session) if revs is None else revs
    trees = {r['sha']: session.git.tree(r['sha']) for r in revs}
    blobs: dict[str, str] = {}
    for tree in trees.values():
        for oid in tree.values():
            if oid not in blobs:
                data = session.git.blob(oid)
                blobs[oid] = data.decode('latin-1') if b'\0' in data else data.decode('utf-8', errors='replace')
    return {
        'session': name, 'me': _git_user(session.repo), 'docHint': session.doc_hint,
        'revisions': revs, 'trees': trees, 'blobs': blobs,
    }


def messages_json(session: Session, sha: str) -> dict:
    """The session at ``sha`` message by message, for the viewer's `slack`, `source` and `blocks` views.

    Each message has its Markdown (``md``), ``sender`` and ``icon`` (as in the diff), ``ids`` (``<remote>:<ts>``),
    ``reactions`` (its reactions line's, `thrds.reactions`), and, on a Slack session, ``payload``: the body
    `SlackClient.post` would send for it (`message_payload`, without the reactions line), built offline.
    Others' replies get one too, though thrds never sends them, so they draw the same way. ``me`` is the session repo's
    git ``user.name``, which the `slack` view shows on the session's own messages. ``emoji`` maps a custom emoji to its
    file; ``unicode`` maps each standard emoji a payload names to its character, since Slack's payloads carry only
    names."""
    snap = session.snapshot(sha)
    platform = session.state(sha).get('platform')
    client = SlackClient(token='', channel='') if platform == 'slack' else None
    threads = []
    for t in snap.threads:
        messages = []
        for m in t.messages:
            body, reactions = _split_reactions(m.md)
            messages.append({
                'md': m.md,
                'sender': m.sender,
                'icon': m.icon,
                'ids': list(m.ids),
                'reactions': reactions,
                'payload': client.message_payload(body) if client is not None and t.error is None else None,
            })
        threads.append({'slug': t.slug, 'file': t.file, 'state': t.state, 'target': t.target, 'messages': messages})
    names = _emoji_names([m['payload'] for t in threads for m in t['messages']])
    names |= {r.split('::')[0] for t in threads for m in t['messages'] for r in m['reactions']}
    unicode = {
        n: c for n in sorted(names - set(snap.emoji))
        if (c := emoji_lib.emojize(f':{n}:', language='alias')) != f':{n}:'
    }
    return {
        'sha': sha, 'platform': platform, 'me': _git_user(session.repo), 'emoji': snap.emoji, 'unicode': unicode,
        'threads': threads,
    }


def make_handler(session: Session, name: str, dist_dir: Path = DIST_DIR) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:
            pass

        def _send(self, status: int, body: bytes, content_type: str, cache: str | None = None) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache or "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _json(self, status: int, obj: dict, cache: str | None = None) -> None:
            self._send(status, json.dumps(obj, ensure_ascii=False).encode(), "application/json; charset=utf-8", cache)

        def do_GET(self) -> None:
            url = urlsplit(self.path)
            path = url.path
            q = {k: v[-1] for k, v in parse_qs(url.query).items()}
            try:
                if path.startswith("/api/"):
                    self._api(path[len("/api/"):], q)
                else:
                    self._static(path)
            except VersionsError as e:
                self._json(404, {"error": str(e)})
            except (KeyError, ValueError) as e:
                self._json(400, {"error": f"bad request: {e}"})

        def _api(self, route: str, q: dict[str, str]) -> None:
            repo = session.repo
            if route == "raw":
                revs = raw_revisions(session)
                etag = raw_etag(name, session, revs)
                if self.headers.get("If-None-Match") == etag:
                    self.send_response(304)
                    self.send_header("ETag", etag)
                    self.send_header("Cache-Control", "no-cache")
                    self.end_headers()
                    return
                body = json.dumps(raw_json(session, name, revs), ensure_ascii=False).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-cache")
                self.send_header("ETag", etag)
                self.end_headers()
                self.wfile.write(body)
            elif route == "revisions":
                self._json(200, {"session": name, "revisions": session.timeline()})
            elif route.startswith("snapshot/"):
                sha = resolve(repo, route[len("snapshot/"):])
                self._json(200, snapshot_json(session, sha), _IMMUTABLE)
            elif route.startswith("messages/"):
                sha = resolve(repo, route[len("messages/"):])
                self._json(200, messages_json(session, sha), _IMMUTABLE)
            elif route == "diff":
                b = resolve(repo, q["b"])
                a = resolve(repo, q["a"]) if q.get("a") else None
                self._json(200, session.diff(a, b, ws=q.get("ws") == "1"), _IMMUTABLE if a else None)
            elif route == "lines":
                b = resolve(repo, q["b"])
                a = resolve(repo, q["a"]) if q.get("a") else None
                self._json(200, {"files": session.lines(a, b)}, _IMMUTABLE if a else None)
            elif route == "history":
                sha = resolve(repo, q["sha"])
                self._json(200, {"versions": session.history(sha, q["slug"], int(q["i"]))}, _IMMUTABLE)
            elif route.startswith("blob/"):
                rest = route[len("blob/"):]
                rev, _, file = rest.partition("/")
                file = unquote(file)
                if not file or "/" in file or file.startswith("."):
                    raise ValueError(f"not a session file: {file!r}")
                body = session.blob(resolve(repo, rev), file)
                ctype = mimetypes.guess_type(file)[0] or "application/octet-stream"
                self._send(200, body, ctype, _IMMUTABLE)
            else:
                self._json(404, {"error": f"no endpoint /api/{route}"})

        def _static(self, path: str) -> None:
            name = path.lstrip("/") or "index.html"
            file = (dist_dir / name).resolve()
            if not file.is_relative_to(dist_dir.resolve()) or not file.is_file():
                # The page is one HTML file; any other path (a deep link) gets it.
                file = dist_dir / "index.html"
                if not file.is_file():
                    self._json(404, {"error": "viewer bundle missing: see thrds/versions_view/BUNDLE_PROVENANCE"})
                    return
            self._send(200, file.read_bytes(), _CONTENT_TYPES.get(file.suffix, "application/octet-stream"))

    return Handler


def serve(
    session: Session,
    name: str,
    port: int,
    dist_dir: Path = DIST_DIR,
    *,
    host: str = "127.0.0.1",
) -> ThreadingHTTPServer:
    """Bind and return the server (the caller runs ``serve_forever``; port 0 picks a free one)."""
    return ThreadingHTTPServer((host, port), make_handler(session, name, dist_dir))
