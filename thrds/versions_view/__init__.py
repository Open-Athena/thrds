"""HTTP plumbing for `slck versions`: the version viewer over a session repo (`specs/version-viewer.md`).

The page computes everything (revisions, diffs, line diffs, histories, Slack payloads) with the TS engine, from the
history this serves raw. Endpoints, all read-only but the last:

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
  CLI would refuse, 502 when Slack fails. A plan carries a ``digest`` of what it would send (`thrds.plans.plan_digest`),
  and the caps a ``send`` list: the remotes the page may push to (`thrds.plans.caps_json`).
- ``POST /api/push`` ``{"remote", "digest"}``: push to the session's self-DM staging, from the page
  (`specs/viewer-editing.md`, Phase 3). Only if a fresh plan's digest is the one the page showed; else 409 with the
  fresh plan. Then it runs ``slck push -y -r REMOTE`` in the session (`run_push`), and returns its output's lines.
- ``GET /api/edit``: whether the page may write (``{"edit": bool}``).
- ``PUT /api/thread/<file>`` ``{"content", "base"}``: write a thread file the page edited (`specs/viewer-editing.md`,
  Phase 2), if it's still the one the page loaded: ``base`` is the blob id the page read it at. Else 409 with what's on
  disk (``content``, and its ``base``; ``null`` for a file that's gone). Content that doesn't parse as a thread is a
  400. The file is replaced atomically, keeping its mode; nothing is committed (``push`` commits, as after an editor).

Both writes need the server to allow them (``send``) and come from the page's own origin, as JSON. Bound to 127.0.0.1
unless the caller names another address; writes are allowed there, and elsewhere only when asked.
"""
from __future__ import annotations

import json
import mimetypes
import os
import subprocess
import sys
import threading

from click import ClickException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from collections.abc import Callable
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from ..md import parse_thread
from ..plans import PlansUnavailable, caps_json, default_client, plan_digest, plan_json
from ..slack import SlackApiError, SlackClient
from ..threadfile import THREAD_FILE_RE
from ..versions import (
    WORKTREE,
    Session,
    VersionsError,
    blob_id,
    has_commits,
    is_session_file,
    raw_etag,
    raw_json,
    raw_remotes,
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

PushRunner = Callable[[Path, str], tuple[int, list[str]]]


def run_push(repo: Path, remote: str) -> tuple[int, list[str]]:
    """``slck push -y -r REMOTE`` in the session at ``repo``, as a terminal runs it (its own process, so its commit,
    its Slack client and its output are the CLI's): the exit code, and the output's lines, stdout and stderr
    interleaved. ``-y``: the page asked before sending, with the plan's deletions in view."""
    r = subprocess.run(
        [sys.executable, "-c", "from thrds.cli import slack_main; slack_main()", "push", "-y", "-r", remote],
        cwd=repo, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=600,
    )
    return r.returncode, r.stdout.splitlines()


def make_handler(
    session: Session,
    name: str,
    dist_dir: Path = DIST_DIR,
    slack_client: Callable[[], SlackClient] = default_client,
    *,
    send: bool = False,
    push_runner: PushRunner = run_push,
) -> type[BaseHTTPRequestHandler]:
    """The server's handler; ``slack_client`` makes the client plans run on (raising `PlansUnavailable` without
    one). ``send`` allows the writes: ``POST /api/push``, which runs ``push_runner``, and ``PUT /api/thread/<file>``."""
    writing = threading.Lock()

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
            self._guarded(lambda: self._api(path[len("/api/"):], q) if path.startswith("/api/") else self._static(path))

        def do_POST(self) -> None:
            path = urlsplit(self.path).path
            self._guarded(lambda: self._push() if path == "/api/push" else self._json(404, {"error": f"no endpoint {path}"}))

        def do_PUT(self) -> None:
            path = urlsplit(self.path).path
            prefix = "/api/thread/"
            self._guarded(
                lambda: self._put_thread(unquote(path[len(prefix):])) if path.startswith(prefix) else self._json(404, {"error": f"no endpoint {path}"})
            )

        def _guarded(self, handle: Callable[[], None]) -> None:
            try:
                handle()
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
                remotes = raw_remotes(session)
                etag = raw_etag(name, session, revs, wt, remotes)
                if self.headers.get("If-None-Match") == etag:
                    self.send_response(304)
                    self.send_header("ETag", etag)
                    self.send_header("Cache-Control", "no-cache")
                    self.end_headers()
                    return
                body = json.dumps(raw_json(session, name, revs, wt, remotes), ensure_ascii=False).encode()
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
            elif route == "edit":
                self._json(200, {"edit": send})
            elif route == "plan":
                client = slack_client()
                if "remote" not in q:
                    self._json(200, caps_json(repo, client if send else None))
                    return
                self._json(200, self._stamped(plan_json(repo, q["remote"], q.get("slug"), client)))
            else:
                self._json(404, {"error": f"no endpoint /api/{route}"})

        def _stamped(self, plan: dict) -> dict:
            """``plan`` with the revision its files are at (``WORKTREE``, with its ``stamp``, or ``HEAD``'s sha), and
            its ``digest``."""
            revs = raw_revisions(session)
            wt = worktree(session, revs[0]["sha"]) if revs else None
            return {
                "revision": WORKTREE if wt else revs[0]["sha"] if revs else None,
                "stamp": wt.stamp if wt else None,
                **plan,
                "digest": plan_digest(plan),
            }

        def _refused(self, what: str, method: str) -> bool:
            """Answer (and return true) for a write the page may not make: writes are off here (403), it's from
            another origin (403), or it isn't JSON (415: a form any page could submit)."""
            if not send:
                self._json(403, {"error": "writes from the page are off: `slck versions` serves another address without `-e`"})
                return True
            origin = self.headers.get("Origin")
            if origin is not None and origin != f"http://{self.headers.get('Host')}":
                self._json(403, {"error": f"{what} from another origin ({origin})"})
                return True
            if (self.headers.get("Content-Type") or "").split(";")[0].strip() != "application/json":
                self._json(415, {"error": f"{what} is a JSON {method}"})
                return True
            return False

        def _body(self) -> dict:
            return json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")

        def _put_thread(self, file: str) -> None:
            """``PUT /api/thread/<file>``: write the page's edit of a thread file, if the file is still what the page
            read (``base``)."""
            if self._refused("an edit", "PUT"):
                return
            m = THREAD_FILE_RE.match(file)
            if m is None:
                raise ValueError(f"not a thread file: {file!r}")
            body = self._body()
            content, base = body["content"], body["base"]
            if not isinstance(content, str) or not isinstance(base, str):
                raise ValueError("`content` and `base` are strings")
            path = session.repo / file
            with writing:
                current = path.read_bytes() if path.is_file() else None
                at = None if current is None else blob_id(current, session.git.oid_len)
                if at != base:
                    self._json(409, {
                        "error": f"{file} changed on disk since the page read it",
                        "content": None if current is None else current.decode("utf-8", errors="replace"),
                        "base": at,
                    })
                    return
                parse_thread(content, m.group(2))
                data = content.encode()
                tmp = path.with_name(f".{file}.{os.getpid()}.tmp")
                tmp.write_bytes(data)
                os.chmod(tmp, path.stat().st_mode & 0o7777)
                os.replace(tmp, path)
            self._json(200, {"base": blob_id(data, session.git.oid_len)})

        def _push(self) -> None:
            """``POST /api/push``: send exactly the plan the page showed, to the session's self-DM staging."""
            if self._refused("a push", "POST"):
                return
            body = self._body()
            remote, digest = body["remote"], body["digest"]
            client = slack_client()
            if remote not in caps_json(session.repo, client)["send"]:
                self._json(403, {"error": f"the page pushes only to your self-DM staging, not {remote!r}"})
                return
            fresh = self._stamped(plan_json(session.repo, remote, None, client))
            if fresh["digest"] != digest:
                self._json(409, {"error": "the plan changed since the page showed it: read it again", "plan": fresh})
                return
            code, lines = push_runner(session.repo, remote)
            if code == 0:
                self._json(200, {"lines": lines})
            else:
                self._json(502, {"error": f"`slck push` exited {code}", "lines": lines})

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
    send: bool | None = None,
    push_runner: PushRunner = run_push,
) -> ThreadingHTTPServer:
    """Bind and return the server (the caller runs ``serve_forever``; port 0 picks a free one). ``send`` (allowing
    the page to push to the self-DM) defaults to whether ``host`` is this machine's loopback address."""
    allowed = host in LOOPBACK if send is None else send
    return ThreadingHTTPServer((host, port), make_handler(session, name, dist_dir, slack_client, send=allowed, push_runner=push_runner))


LOOPBACK = ("127.0.0.1", "localhost", "::1")
