"""HTTP plumbing for `slck versions`: the version viewer over a session repo (`specs/version-viewer.md`).

Endpoints, all read-only:

- ``GET /``, ``GET /<asset>``: the vendored ``dist/`` (built from the `ts` branch's ``src/version-view/``; see
  ``BUNDLE_PROVENANCE``).
- ``GET /api/revisions``: ``{"session", "revisions": [{sha, parent, time, author, message, kind, refs, summary}]}``,
  newest first.
- ``GET /api/snapshot/<sha>``: ``{"sha", "layout", "threads", "emoji"}``, every block rendered unchanged.
- ``GET /api/diff?b=<sha>[&a=<sha>][&ws=1]``: `thrds.versions.diff` (``a`` defaults to ``b``'s first parent).
- ``GET /api/lines?b=<sha>[&a=<sha>]``: ``{"files": [{a, b, patch}]}``, the raw per-file unified diffs.
- ``GET /api/history?sha=<sha>&slug=<slug>&i=<index>``: ``{"versions": […]}``, one message's versions.
- ``GET /api/blob/<sha>/<file>``: a file at a commit (custom emoji, local images).

Everything addressed by sha is immutable, so those responses may be cached forever. Bound to 127.0.0.1 unless the
caller names another address.
"""
from __future__ import annotations

import json
import mimetypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from ..versions import Session, VersionsError, diff, resolve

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
            if route == "revisions":
                self._json(200, {"session": name, "revisions": session.timeline()})
            elif route.startswith("snapshot/"):
                sha = resolve(repo, route[len("snapshot/"):])
                self._json(200, snapshot_json(session, sha), _IMMUTABLE)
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
