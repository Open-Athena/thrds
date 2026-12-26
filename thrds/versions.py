"""A session's git history, for the version viewer and `slck versions` (`specs/version-viewer.md`).

The diff itself is TS-only (the engine on the `ts` branch, `src/versions/`): the viewer's page runs it on the raw
history this module reads (`raw_json`, served as ``/api/raw``), and `slck versions log` / `diff` run its vendored
command (`engine`) through ``node``. What stays here is reading git:

- `revisions`: the commits reachable from ``HEAD``, newest first, with the refs pointing at each.
- `Session`: a session repo's objects (trees, blobs) through one long-lived ``git cat-file``.
- `worktree`: the working tree, when its session files differ from ``HEAD``'s: `raw_json` adds it as a pseudo-revision,
  `WORKTREE` (`specs/viewer-pending-changes.md`).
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

import yaml

from .threadfile import THREAD_FILE_RE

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
        self.oid_len = 32 if _git(repo, 'rev-parse', '--show-object-format').strip() == 'sha256' else 20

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
            oid = data[nul + 1:nul + 1 + self.oid_len].hex()
            i = nul + 1 + self.oid_len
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


def open_session(root: Path) -> Session:
    """The session repo at ``root``. A session whose ``thrds.yml`` isn't tracked (capture) names its doc there."""
    doc_hint = None
    state = root / 'thrds.yml'
    if state.exists():
        data = yaml.safe_load(state.read_text())
        if isinstance(data, dict):
            doc_hint = data.get('doc_path')
    return Session(root, doc_hint=doc_hint)


def _git_user(repo: Path) -> str | None:
    r = subprocess.run(['git', 'config', 'user.name'], cwd=repo, capture_output=True, text=True)
    return r.stdout.strip() or None


def raw_revisions(session: Session) -> list[dict]:
    """The commits reachable from ``HEAD``, newest first, as the engine's ``RawRevision``s."""
    return [
        {'sha': r.sha, 'parent': r.parent, 'time': r.time, 'author': r.author, 'message': r.message, 'refs': list(r.refs)}
        for r in revisions(session.repo)
    ]


# --- the working tree ------------------------------------------------------------------------------------------------

WORKTREE = 'WORKTREE'
"""The working tree's pseudo-revision: its ``sha`` in `raw_json`, and the revision in ``/api/blob/WORKTREE/<file>``."""


def is_session_file(name: str) -> bool:
    """A thread file (``NN-slug.md``), the state (``thrds.yml``) or a custom emoji (``emoji-*``): the untracked files
    the working tree's pseudo-revision includes."""
    return bool(THREAD_FILE_RE.match(name)) or name == 'thrds.yml' or name.startswith('emoji-')


@dataclass(frozen=True)
class Worktree:
    """The working tree, where its files differ from ``HEAD``'s.

    ``tree`` maps each file to its blob id; ``files`` holds the contents of each blob id ``HEAD``'s tree doesn't have
    (read once, and hashed from those same bytes, so an id never names content it wasn't computed from); ``time`` is
    the newest change's mtime; ``stamp`` is a hash of ``tree``, which changes with every edit (``WORKTREE`` doesn't).
    """
    tree: dict[str, str]
    files: dict[str, bytes]
    time: int
    stamp: str


def blob_id(data: bytes, oid_len: int) -> str:
    """``git hash-object``'s id for ``data`` (no filters: session repos have none)."""
    h = hashlib.sha256() if oid_len == 32 else hashlib.sha1()
    h.update(b'blob %d\0' % len(data))
    h.update(data)
    return h.hexdigest()


def worktree_paths(repo: Path) -> list[str]:
    """The files `worktree` reads: from ``git status``, tracked ones changed or deleted (staged or not), plus untracked
    session files (`is_session_file`), at the repo's root only (session repos are flat). ``--no-optional-locks``: the
    viewer polls this while ``slck`` commits, so it mustn't take the index lock to refresh stat info."""
    status = _git(repo, '--no-optional-locks', 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=normal')
    paths = []
    for entry in status.split('\0'):
        if not entry:
            continue
        xy, path = entry[:2], entry[3:]
        if '/' in path or (xy == '??' and not is_session_file(path)):
            continue
        paths.append(path)
    return paths


def worktree(session: Session, head: str) -> Worktree | None:
    """The working tree when its files differ from commit ``head``'s (``HEAD``), else ``None``.

    Files come from `worktree_paths`: the pseudo-revision is the working tree, not the index.
    """
    repo = session.repo
    paths = worktree_paths(repo)
    if not paths:
        return None
    head_tree = session.git.tree(head)
    tree = dict(head_tree)
    files: dict[str, bytes] = {}
    mtimes: list[float] = []
    for path in paths:
        file = repo / path
        if not file.is_file():
            tree.pop(path, None)
            mtimes.append(repo.stat().st_mtime)
            continue
        data = file.read_bytes()
        mtimes.append(file.stat().st_mtime)
        oid = blob_id(data, session.git.oid_len)
        tree[path] = oid
        files[oid] = data
    if tree == head_tree:
        return None
    known = set(head_tree.values())
    stamp = hashlib.sha1(json.dumps(sorted(tree.items())).encode()).hexdigest()
    return Worktree(
        tree=dict(sorted(tree.items())),
        files={oid: data for oid, data in files.items() if oid not in known},
        time=int(max(mtimes)),
        stamp=stamp,
    )


#: The tracking remotes whose snapshots `raw_json` sends (`thrds.tracking`'s ``STAGING`` and ``PROD``): the page
#: compares the newest version with each.
SNAPSHOT_REMOTES = ('staging', 'prod')


def raw_remotes(session: Session) -> dict[str, dict]:
    """The tracking refs (``refs/remotes/<name>``: ``staging``, ``prod``, the gist mirror's ``<remote>/<branch>``),
    each's commit and its committer time, whether or not ``HEAD``'s history has it: the engine's ``Source.remotes``.
    """
    out: dict[str, dict] = {}
    fmt = '--format=%(objectname) %(committerdate:unix) %(refname)'
    for line in _git(session.repo, 'for-each-ref', fmt, 'refs/remotes').splitlines():
        sha, time, ref = line.split(' ', 2)
        name = ref[len('refs/remotes/'):]
        if name.endswith('/HEAD') or not time:
            continue
        out[name] = {'sha': sha, 'time': int(time)}
    return out


def raw_etag(
    name: str,
    session: Session,
    revs: list[dict],
    wt: Worktree | None = None,
    remotes: dict[str, dict] | None = None,
) -> str:
    """What `raw_json` is a function of: the commits and their refs (trees and blobs follow from the shas), the
    working tree's files (`Worktree.stamp`), and the tracking refs (`raw_remotes`), which move outside the history."""
    remotes = raw_remotes(session) if remotes is None else remotes
    key = json.dumps([name, session.doc_hint, revs, wt and wt.stamp, remotes], sort_keys=True).encode()
    return f'"{hashlib.sha1(key).hexdigest()}"'


def _text(data: bytes) -> str:
    """A blob as `raw_json` sends it: Latin-1 if it has a NUL byte (binary: one character per byte), else UTF-8."""
    return data.decode('latin-1') if b'\0' in data else data.decode('utf-8', errors='replace')


def raw_json(
    session: Session,
    name: str,
    revs: list[dict] | None = None,
    wt: Worktree | None = None,
    remotes: dict[str, dict] | None = None,
) -> dict:
    """The session's history as the engine reads it (``memorySource``): ``revisions`` (`raw_revisions`), ``trees``
    (commit sha → file name → blob id) and ``blobs`` (blob id → text), ``remotes`` (`raw_remotes`; the
    `SNAPSHOT_REMOTES`' trees are in ``trees`` too, in or out of the history), plus ``session``, ``me`` (the repo's
    git ``user.name``) and ``docHint``.

    With ``wt`` (`worktree`), the working tree comes first, as revision `WORKTREE`: its parent is ``HEAD``, its
    message ``uncommitted changes``, and its ``stamp`` the `Worktree`'s, which the page keys its caches on.

    A blob with a NUL byte is binary (an image): it goes as Latin-1, one character per byte, so the engine's NUL test
    and its byte-wise rename scores see the bytes themselves. Other blobs are UTF-8.
    """
    revs = raw_revisions(session) if revs is None else revs
    me = _git_user(session.repo)
    trees = {r['sha']: session.git.tree(r['sha']) for r in revs}
    blobs = {oid: _text(data) for oid, data in wt.files.items()} if wt else {}
    if wt is not None:
        revs = [{
            'sha': WORKTREE, 'parent': revs[0]['sha'], 'time': wt.time, 'author': me or '',
            'message': 'uncommitted changes', 'refs': [], 'stamp': wt.stamp,
        }, *revs]
        trees = {WORKTREE: wt.tree, **trees}
    remotes = raw_remotes(session) if remotes is None else remotes
    for r in SNAPSHOT_REMOTES:
        if r in remotes and remotes[r]['sha'] not in trees:
            trees[remotes[r]['sha']] = session.git.tree(remotes[r]['sha'])
    for tree in trees.values():
        for oid in tree.values():
            if oid not in blobs:
                blobs[oid] = _text(session.git.blob(oid))
    return {
        'session': name, 'me': me, 'docHint': session.doc_hint,
        'revisions': revs, 'trees': trees, 'blobs': blobs, 'remotes': remotes,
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
