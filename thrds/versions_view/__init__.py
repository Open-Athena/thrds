"""HTTP plumbing for `slck versions`: the version viewer over a session repo (`specs/version-viewer.md`).

The page computes everything (revisions, diffs, line diffs, histories, Slack payloads) with the TS engine, from the
history this serves raw. Endpoints, all read-only:

- ``GET /``, ``GET /<asset>``: the vendored ``dist/`` (built from the `ts` branch's ``src/version-view/``; see
  ``BUNDLE_PROVENANCE``).
- ``GET /api/raw``: the whole history (`thrds.versions.raw_json`), plus the working tree as revision ``WORKTREE`` when
  it differs from ``HEAD`` (`thrds.versions.worktree`). Its ``ETag`` covers both, so polling it costs a 304 until a
  commit or ref moves or a session file is edited.
- ``GET /api/blob/<sha>/<file>``: a file at a commit (custom emoji, local images), cacheable forever; at ``WORKTREE``,
  the file on disk (a session file, or one ``HEAD`` tracks), never cached.
- ``GET /api/plan``: what the page can ask a plan for (`thrds.plans.caps_json`); ``GET /api/plan?remote=R[&slug=S]``:
  what ``push`` (a staging-role ``R``) or ``promote S`` (``R`` = ``prod``) would do (`thrds.plans.plan_json`), stamped
  with the revision the files are at (``revision``: ``WORKTREE`` or ``HEAD``'s sha; ``stamp``). Read-only against
  Slack, but each costs Slack calls, so the page asks only on demand. 503 without a Slack token, 400 for a plan the
  CLI would refuse, 502 when Slack fails.

Bound to 127.0.0.1 unless the caller names another address.
"""
from __future__ import annotations

import json
import mimetypes

from click import ClickException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from collections.abc import Callable
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from ..plans import PlansUnavailable, caps_json, default_client, plan_json
from ..slack import SlackApiError, SlackClient
from ..versions import (
    WORKTREE,
    Session,
    VersionsError,
    has_commits,
    is_session_file,
    raw_etag,
    raw_json,
    raw_revisions,
    resolve,
    worktree,
)

# The preview server's 3077 and `rewrite review`'s 3078, plus one.
DEFAULT_PORT = 3079

DIST_DIR = Path(__file__).parent / "dist"

_CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
}

_IMMUTABLE = "public, max-age=31536000, immutable"


def make_handler(
    session: Session,
    name: str,
    dist_dir: Path = DIST_DIR,
    slack_client: Callable[[], SlackClient] = default_client,
) -> type[BaseHTTPRequestHandler]:
    """The server's handler; ``slack_client`` makes the client plans run on (raising `PlansUnavailable` without
    one)."""
    def _worktree_file(file: str) -> bytes:
        """``file`` on disk, if it's a session file or one ``HEAD`` tracks: the working tree's pseudo-revision has
        nothing else."""
        path = session.repo / file
        tracked = has_commits(session.repo) and file in session.git.tree("HEAD")
        if not (is_session_file(file) or tracked) or not path.is_file():
            raise VersionsError(f"no {file} in the working tree")
        return path.read_bytes()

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
            except PlansUnavailable as e:
                self._json(503, {"error": str(e)})
            except ClickException as e:
                self._json(400, {"error": e.format_message()})
            except SlackApiError as e:
                self._json(502, {"error": f"Slack: {e}"})
            except (KeyError, ValueError) as e:
                self._json(400, {"error": f"bad request: {e}"})

        def _api(self, route: str, q: dict[str, str]) -> None:
            repo = session.repo
            if route == "raw":
                revs = raw_revisions(session)
                wt = worktree(session, revs[0]["sha"]) if revs else None
                etag = raw_etag(name, session, revs, wt)
                if self.headers.get("If-None-Match") == etag:
                    self.send_response(304)
                    self.send_header("ETag", etag)
                    self.send_header("Cache-Control", "no-cache")
                    self.end_headers()
                    return
                body = json.dumps(raw_json(session, name, revs, wt), ensure_ascii=False).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-cache")
                self.send_header("ETag", etag)
                self.end_headers()
                self.wfile.write(body)
            elif route.startswith("blob/"):
                rest = route[len("blob/"):]
                rev, _, file = rest.partition("/")
                file = unquote(file)
                if not file or "/" in file or file.startswith("."):
                    raise ValueError(f"not a session file: {file!r}")
                ctype = mimetypes.guess_type(file)[0] or "application/octet-stream"
                if rev == WORKTREE:
                    self._send(200, _worktree_file(file), ctype)
                else:
                    self._send(200, session.blob(resolve(repo, rev), file), ctype, _IMMUTABLE)
            elif route == "plan":
                client = slack_client()
                if "remote" not in q:
                    self._json(200, caps_json(repo))
                    return
                revs = raw_revisions(session)
                wt = worktree(session, revs[0]["sha"]) if revs else None
                plan = plan_json(repo, q["remote"], q.get("slug"), client)
                self._json(200, {
                    "revision": WORKTREE if wt else revs[0]["sha"] if revs else None,
                    "stamp": wt.stamp if wt else None,
                    **plan,
                })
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
    slack_client: Callable[[], SlackClient] = default_client,
) -> ThreadingHTTPServer:
    """Bind and return the server (the caller runs ``serve_forever``; port 0 picks a free one)."""
    return ThreadingHTTPServer((host, port), make_handler(session, name, dist_dir, slack_client))
