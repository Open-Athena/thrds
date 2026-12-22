"""A session's git history, for the version viewer and `slck versions` (`specs/version-viewer.md`).

The diff itself is TS-only (the engine on the `ts` branch, `src/versions/`): the viewer's page runs it on the raw
history this module reads (`raw_json`, served as ``/api/raw``), and `slck versions log` / `diff` run its vendored
command (`engine`) through ``node``. What stays here is reading git:

- `revisions`: the commits reachable from ``HEAD``, newest first, with the refs pointing at each.
- `Session`: a session repo's objects (trees, blobs) through one long-lived ``git cat-file``.
- `raw_json`: the whole history as the engine reads it: revisions, each commit's files, and every blob's text.
"""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
import threading
from dataclasses import dataclass
from pathlib import Path

# The engine's command, built with the viewer (`scripts/sync-versions-bundle`).
ENGINE = Path(__file__).parent / 'versions_view' / 'dist' / 'engine.mjs'


class VersionsError(RuntimeError):
    """A git call failed, or a revision doesn't exist."""


def _git(repo: Path, *args: str) -> str:
    r = subprocess.run(['git', *args], cwd=repo, capture_output=True, text=True)
    if r.returncode != 0:
        raise VersionsError(f"git {' '.join(args)} failed (exit {r.returncode}): {r.stderr.strip()}")
    return r.stdout


class GitReader:
    """A repo's objects through one long-lived ``git cat-file --batch`` (a fork per blob made a 28-commit timeline
    take seconds). Serialized by a lock: the viewer's server is threaded."""

    def __init__(self, repo: Path):
        self.repo = repo
        self._proc: subprocess.Popen | None = None
        self._lock = threading.Lock()
        self._oid_len = 32 if _git(repo, 'rev-parse', '--show-object-format').strip() == 'sha256' else 20

    def read(self, spec: str) -> tuple[str, bytes] | None:
        """``(type, contents)`` of object ``spec`` (``<sha>``, ``<sha>:<path>``, ``<sha>^{tree}``), or ``None``."""
        with self._lock:
            if self._proc is None or self._proc.poll() is not None:
                self._proc = subprocess.Popen(
                    ['git', 'cat-file', '--batch'], cwd=self.repo, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                )
            proc = self._proc
            assert proc.stdin is not None and proc.stdout is not None
            proc.stdin.write(spec.encode() + b'\n')
            proc.stdin.flush()
            header = proc.stdout.readline().decode().rstrip('\n').split(' ')
            if len(header) != 3:
                return None
            data = proc.stdout.read(int(header[2]))
            proc.stdout.read(1)
            return header[1], data

    def tree(self, sha: str) -> dict[str, str]:
        """The root of commit ``sha``'s tree: blob name → blob id (session repos are flat: gists have no
        directories)."""
        r = self.read(f'{sha}^{{tree}}')
        if r is None:
            raise VersionsError(f"no tree at {sha}")
        data, out, i = r[1], {}, 0
        while i < len(data):
            sp = data.index(b' ', i)
            nul = data.index(b'\0', sp)
            mode, name = data[i:sp], data[sp + 1:nul].decode()
            oid = data[nul + 1:nul + 1 + self._oid_len].hex()
            i = nul + 1 + self._oid_len
            if mode.startswith(b'100'):
                out[name] = oid
        return out

    def blob(self, spec: str) -> bytes:
        r = self.read(spec)
        if r is None or r[0] != 'blob':
            raise VersionsError(f"no blob {spec}")
        return r[1]

    def close(self) -> None:
        with self._lock:
            if self._proc is not None:
                self._proc.kill()
                self._proc.wait()
                self._proc = None


def resolve(repo: Path, rev: str) -> str:
    """The full sha of commit ``rev``. Only hex shas and ``HEAD``-relative names are accepted, so a value from a URL
    can't reach git as an option."""
    if not re.fullmatch(r'[0-9a-f]{4,40}|HEAD(?:[~^]\d*)*', rev):
        raise VersionsError(f"not a revision: {rev!r}")
    return _git(repo, 'rev-parse', '--verify', '--quiet', f'{rev}^{{commit}}').strip()


# --- revisions -------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Revision:
    """One commit: ``parent`` is its first parent (``None`` for the root), ``time`` the committer time (epoch
    seconds), ``message`` the subject line."""
    sha: str
    parent: str | None
    time: int
    author: str
    message: str
    refs: tuple[str, ...] = ()


def _ref_names(repo: Path) -> dict[str, list[str]]:
    """sha → short names of the refs pointing at it: ``HEAD``, ``staging`` / ``prod`` (``refs/remotes/<name>``),
    ``upstream``, other branches, ``<remote>/<branch>`` and tags. The checked-out branch is ``HEAD``."""
    out: dict[str, list[str]] = {}
    head = _git(repo, 'rev-parse', '--verify', '--quiet', 'HEAD').strip()
    out.setdefault(head, []).append('HEAD')
    current = subprocess.run(
        ['git', 'symbolic-ref', '--quiet', 'HEAD'], cwd=repo, capture_output=True, text=True,
    ).stdout.strip()
    for line in _git(repo, 'for-each-ref', '--format=%(objectname) %(refname)').splitlines():
        sha, ref = line.split(' ', 1)
        if ref == current or ref == 'refs/stash' or ref.endswith('/HEAD'):
            continue
        for prefix in ('refs/heads/', 'refs/remotes/', 'refs/tags/'):
            if ref.startswith(prefix):
                out.setdefault(sha, []).append(ref[len(prefix):])
                break
    return out


def has_commits(repo: Path) -> bool:
    return subprocess.run(
        ['git', 'rev-parse', '--verify', '--quiet', 'HEAD'], cwd=repo, capture_output=True,
    ).returncode == 0


def revisions(repo: Path) -> list[Revision]:
    """The commits reachable from ``HEAD``, newest first (topological order)."""
    if not has_commits(repo):
        return []
    refs = _ref_names(repo)
    out: list[Revision] = []
    log = _git(repo, 'log', '--topo-order', '--format=%H%x1f%P%x1f%ct%x1f%an%x1f%s%x1e', 'HEAD')
    for rec in log.split('\x1e'):
        rec = rec.strip('\n')
        if not rec:
            continue
        sha, parents, ct, author, subject = rec.split('\x1f')
        out.append(Revision(
            sha=sha,
            parent=parents.split()[0] if parents else None,
            time=int(ct),
            author=author,
            message=subject,
            refs=tuple(refs.get(sha, ())),
        ))
    return out


class Session:
    """A session repo, read through one `GitReader`; ``doc_hint`` names the doc of a session whose ``thrds.yml``
    isn't tracked (capture)."""

    def __init__(self, repo: Path, doc_hint: str | None = None):
        self.repo = repo
        self.doc_hint = doc_hint
        self.git = GitReader(repo)

    def close(self) -> None:
        self.git.close()

    def blob(self, sha: str, path: str) -> bytes:
        """The file ``path`` at commit ``sha``."""
        return self.git.blob(f'{sha}:{path}')


def _git_user(repo: Path) -> str | None:
    r = subprocess.run(['git', 'config', 'user.name'], cwd=repo, capture_output=True, text=True)
    return r.stdout.strip() or None


def raw_revisions(session: Session) -> list[dict]:
    """The commits reachable from ``HEAD``, newest first, as the engine's ``RawRevision``s."""
    return [
        {'sha': r.sha, 'parent': r.parent, 'time': r.time, 'author': r.author, 'message': r.message, 'refs': list(r.refs)}
        for r in revisions(session.repo)
    ]


def raw_etag(name: str, session: Session, revs: list[dict]) -> str:
    """What `raw_json` is a function of: the commits and their refs (trees and blobs follow from the shas)."""
    key = json.dumps([name, session.doc_hint, revs], sort_keys=True).encode()
    return f'"{hashlib.sha1(key).hexdigest()}"'


def raw_json(session: Session, name: str, revs: list[dict] | None = None) -> dict:
    """The session's history as the engine reads it (``memorySource``): ``revisions`` (`raw_revisions`), ``trees``
    (commit sha → file name → blob id) and ``blobs`` (blob id → text), plus ``session``, ``me`` (the repo's git
    ``user.name``) and ``docHint``.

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


def engine(raw: dict, *args: str) -> str:
    """Run the engine's command (`ENGINE`: ``timeline``, ``diff …``, ``messages <sha>``) on ``raw`` (`raw_json`),
    and return what it prints."""
    node = shutil.which('node')
    if node is None:
        raise VersionsError('`slck versions log` / `diff` run the diff engine with node, which is not on PATH')
    if not ENGINE.is_file():
        raise VersionsError(f'no engine at {ENGINE}: see thrds/versions_view/BUNDLE_PROVENANCE')
    r = subprocess.run([node, str(ENGINE), *args], input=json.dumps(raw), capture_output=True, text=True)
    if r.returncode != 0:
        raise VersionsError(r.stderr.strip())
    return r.stdout
