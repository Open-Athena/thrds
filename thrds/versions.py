"""A session's git history as revisions, snapshots and semantic diffs (`specs/version-viewer.md`).

- `revisions`: the commits reachable from ``HEAD``, newest first, each with its kind (from the ``thrds: <verb>``
  commit-message prefix) and the refs pointing at it.
- `snapshot`: the session parsed at one commit. Both layouts read: per-thread ``NN-slug.md`` files, and the legacy
  single doc of ``=== slug`` threads, which is split the way ``thrds slack migrate`` splits it (preamble first as
  ``preamble``, then the threads in doc order), so history across a migrate is a layout change and not every thread
  deleted and re-added.
- `diff`: two snapshots compared thread by thread (by slug, with git's rename detection), message by message (by
  posted ts where both sides have one, else by order and similarity), block by block, and word by word or cell by
  cell inside blocks. The result is plain data (`dict` / `list`), so the CLI and the viewer's server share it.
- `summary`: a one-line description of a diff, for the timeline.

A message's blocks are what Slack shows: prose (paragraphs, list items, headings, quotes) with its inline formatting,
fenced code, tables (sent as ``table`` blocks) and the trailing run of image lines (sent as ``image`` blocks).
Headings, ``---`` and list markers go to Slack as typed, so they render literally.
"""
from __future__ import annotations

import bisect
import json
import re
import subprocess
import threading
from collections import Counter
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from functools import lru_cache
from pathlib import Path
from typing import Callable, Sequence

import emoji as emoji_lib
import yaml

from .doc import DocMessage, DocThread, Frontmatter
from .imageblock import image_line, split_trailing_images
from .md import parse_doc, parse_thread, serialize_thread
from .migrate import PREAMBLE_INDEX, PREAMBLE_SLUG
from .tableblock import Table, inline_elements, split_tables, table_markdown
from .threadfile import parse_thread_filename

# Git's empty tree: the "before" side of a root commit.
EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

# `thrds: <verb>` commit-message prefixes the CLI writes. Any other `thrds: …` commit is kind `thrds`; a commit
# without the prefix is a hand or agent edit (`edit`).
TOOL_VERBS = (
    'init', 'migrate', 'push', 'pull', 'fetch', 'promote', 'adopt', 'drop', 'reopen', 'archive', 'capture',
    'reorder',
)

# Two messages (or blocks, or table rows) that aren't equal pair up as one edited item when, counting words, `difflib`'s
# ratio is at least SIMILARITY, or at least CONTAINMENT of the shorter one's words survive in the longer and it has at
# least MIN_CONTAINED_WORDS (so a message that grew a lot still pairs); otherwise they show as removed plus added.
SIMILARITY = 0.5
CONTAINMENT = 0.7
MIN_CONTAINED_WORDS = 5

# Removed and added prose blocks of the same kind next to each other (a list item rewritten past pairing as an edit)
# still pair for word highlights when `difflib`'s word ratio is at least WORD_SIMILARITY: both get ``words``, the inline
# diff between them, so the viewer can mark what changed in each (`_word_pairs`).
WORD_SIMILARITY = 0.2

# A custom emoji in a doc: `![:name:](file)`.
_EMOJI_IMG_RE = re.compile(r'!\[:([a-z0-9_+\-]+):\]\(([^)\s]+)\)')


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
    kind: str
    refs: tuple[str, ...] = ()

    def to_json(self) -> dict:
        return {
            'sha': self.sha, 'parent': self.parent, 'time': self.time, 'author': self.author,
            'message': self.message, 'kind': self.kind, 'refs': list(self.refs),
        }


def commit_kind(subject: str) -> str:
    """``init``, ``push``, … for a ``thrds: <verb>`` subject; ``thrds`` for another ``thrds:`` one; else ``edit``."""
    m = re.match(r'thrds: ([a-z-]+)', subject)
    if m is None:
        return 'edit'
    return m.group(1) if m.group(1) in TOOL_VERBS else 'thrds'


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
            kind=commit_kind(subject),
            refs=tuple(refs.get(sha, ())),
        ))
    return out


# --- blocks ----------------------------------------------------------------------------------------------------------


_FENCE_RE = re.compile(r'^ {0,3}(`{3,}|~{3,})(.*)$')
_HEADING_RE = re.compile(r'^(#{1,6})[ \t]+(.*)$')
_RULE_RE = re.compile(r'^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$')
_QUOTE_RE = re.compile(r'^ {0,3}> ?')
_ITEM_RE = re.compile(r'^([ \t]*)([-*+]|\d+[.)])[ \t]+(.*)$')

PROSE_KINDS = ('para', 'item', 'heading', 'quote')


@dataclass
class Block:
    """One block of a message, as Slack shows it.

    - Prose (``para``, ``item``, ``heading``, ``quote``): ``els``, its inline Markdown as ``rich_text`` elements
      (`tableblock.inline_elements`), standard emoji carrying their ``unicode``; ``prefix`` is the marker as typed
      (``- ``, ``1. ``, ``## ``), empty for a paragraph or quote. Slack shows a heading's literally, and an item's as
      a bullet or number (`thrds.richblocks`) at nesting ``level``.
    - ``code``: ``lang`` and ``lines``.
    - ``table``: ``rows`` (header first) of cell Markdown, and ``aligns``.
    - ``image``: ``url`` and ``alt``.
    - ``rule``: ``---`` (shown literally).

    ``md`` is the block's source.
    """
    kind: str
    md: str
    prefix: str = ''
    level: int = 0
    els: list[dict] = field(default_factory=list)
    lang: str = ''
    lines: list[str] = field(default_factory=list)
    rows: list[list[str]] = field(default_factory=list)
    aligns: list[str | None] = field(default_factory=list)
    url: str = ''
    alt: str = ''
    _keys: dict = field(default_factory=dict, repr=False, compare=False)

    def key(self, ws: bool = False) -> str:
        """Equal for blocks Slack would show the same; ``ws`` counts whitespace runs."""
        if ws not in self._keys:
            self._keys[ws] = self._key(ws)
        return self._keys[ws]

    def _key(self, ws: bool) -> str:
        if self.kind == 'item':
            body = [self.prefix if ws else self.prefix.strip(), self.level, [k for _, k in _tokens(self.els, ws=ws)]]
        elif self.kind in PROSE_KINDS:
            body = [self.prefix, [k for _, k in _tokens(self.els, ws=ws)]]
        elif self.kind == 'code':
            body = [self.lang, self.lines if ws else [line.rstrip() for line in self.lines]]
        elif self.kind == 'table':
            body = [self.rows, self.aligns]
        elif self.kind == 'image':
            body = [self.url, self.alt]
        else:
            body = []
        return json.dumps([self.kind, body], ensure_ascii=False)

    def plain(self) -> str:
        """The block's text, for similarity."""
        if self.kind in PROSE_KINDS:
            return self.prefix + ''.join(_el_plain(e) for e in self.els)
        if self.kind == 'code':
            return '\n'.join(self.lines)
        if self.kind == 'table':
            return '\n'.join(' | '.join(r) for r in self.rows)
        if self.kind == 'image':
            return f'{self.alt} {self.url}'
        return self.md


def _el_plain(el: dict) -> str:
    t = el['type']
    if t == 'text':
        return el['text']
    if t == 'link':
        return el.get('text') or el['url']
    if t == 'emoji':
        return f":{el['name']}:"
    return json.dumps(el, sort_keys=True)


def elements(md: str) -> list[dict]:
    """Inline Markdown as ``rich_text`` elements, standard emoji with their ``unicode``."""
    out = []
    for el in inline_elements(md):
        if el['type'] == 'emoji':
            u = emoji_lib.emojize(f":{el['name']}:", language='alias')
            if u != f":{el['name']}:":
                el = {**el, 'unicode': u}
        out.append(el)
    return out


def _prose(kind: str, text: str, prefix: str = '') -> Block:
    return Block(kind=kind, md=prefix + text, prefix=prefix, els=elements(text))


def _prose_blocks(text: str) -> list[Block]:
    lines = text.split('\n')
    out: list[Block] = []
    # Indents of the items enclosing the current one, for its nesting level (as `thrds.richblocks` nests them).
    stack: list[int] = []
    i = 0

    def starts_block(line: str) -> bool:
        return bool(
            _FENCE_RE.match(line) or _HEADING_RE.match(line) or _RULE_RE.match(line)
            or _QUOTE_RE.match(line) or _ITEM_RE.match(line)
        )

    while i < len(lines):
        line = lines[i]
        if not line.strip():
            i += 1
            continue
        if m := _FENCE_RE.match(line):
            fence = m.group(1)
            j = i + 1
            while j < len(lines):
                c = _FENCE_RE.match(lines[j])
                if c and c.group(1)[0] == fence[0] and len(c.group(1)) >= len(fence) and not c.group(2).strip():
                    break
                j += 1
            body = lines[i + 1:j]
            out.append(Block(kind='code', md='\n'.join(lines[i:j + 1]), lang=m.group(2).strip(), lines=body))
            i = j + 1
            continue
        if _RULE_RE.match(line):
            out.append(Block(kind='rule', md=line.strip()))
            i += 1
            continue
        if m := _HEADING_RE.match(line):
            out.append(_prose('heading', m.group(2).rstrip(), prefix=m.group(1) + ' '))
            i += 1
            continue
        if _QUOTE_RE.match(line):
            j = i
            body = []
            while j < len(lines) and _QUOTE_RE.match(lines[j]):
                body.append(_QUOTE_RE.sub('', lines[j], count=1).rstrip())
                j += 1
            block = _prose('quote', '\n'.join(body))
            block.md = '\n'.join(lines[i:j])
            out.append(block)
            i = j
            continue
        if m := _ITEM_RE.match(line):
            body = [m.group(3).rstrip()]
            j = i + 1
            while j < len(lines) and lines[j].strip() and lines[j][:1] in ' \t' and not starts_block(lines[j]):
                body.append(lines[j].strip())
                j += 1
            block = _prose('item', '\n'.join(body), prefix=f'{m.group(1)}{m.group(2)} ')
            block.md = '\n'.join(lines[i:j])
            indent = len(m.group(1).expandtabs(4))
            if not out or out[-1].kind != 'item':
                stack = []
            while stack and indent < stack[-1]:
                stack.pop()
            if not stack or indent >= stack[-1] + 2:
                stack.append(indent)
            block.level = len(stack) - 1
            out.append(block)
            i = j
            continue
        j = i
        body = []
        while j < len(lines) and lines[j].strip() and (j == i or not starts_block(lines[j])):
            body.append(lines[j].rstrip())
            j += 1
        out.append(_prose('para', '\n'.join(body)))
        i = j
    return out


@lru_cache(maxsize=8192)
def parse_blocks(md: str) -> list[Block]:
    """A message's Markdown as `Block`s, in order. Cached: the same message text recurs across commits (callers don't
    mutate the result)."""
    body, images = split_trailing_images(md)
    try:
        segments = split_tables(body)
    except ValueError:
        segments = [body] if body else []
    out: list[Block] = []
    for seg in segments:
        if isinstance(seg, Table):
            out.append(Block(
                kind='table', md=table_markdown(seg, comment=False),
                rows=[[c.strip() for c in row] for row in seg.rows], aligns=list(seg.aligns),
            ))
        else:
            out.extend(_prose_blocks(seg))
    for ref in images:
        out.append(Block(kind='image', md=image_line(ref), url=ref.url, alt=ref.alt))
    return out


# --- snapshots -------------------------------------------------------------------------------------------------------


@dataclass
class Message:
    """One message: its Markdown and blocks; ``sender``, how it's attributed when not to the session's default
    identity (``@alice`` for someone else's reply, else a sender profile's name); ``icon``, that profile's avatar
    (``:emoji:`` or a URL); ``ids``, its message ids at each remote (``prod:<ts>``, ``staging:<ts>``)."""
    md: str
    blocks: list[Block]
    sender: str | None = None
    icon: str | None = None
    ids: tuple[str, ...] = ()
    _keys: dict = field(default_factory=dict, repr=False, compare=False)

    def key(self, ws: bool = False) -> str:
        if ws not in self._keys:
            self._keys[ws] = json.dumps([self.sender, [b.key(ws) for b in self.blocks]], ensure_ascii=False)
        return self._keys[ws]

    def plain(self) -> str:
        return '\n\n'.join(b.plain() for b in self.blocks)


@dataclass
class SnapThread:
    """One thread at one commit. ``index`` is its ``NN`` prefix (its position in a legacy doc); ``state`` and
    ``target`` come from ``thrds.yml``. ``error`` is set when the file didn't parse; it is then one message holding
    the whole file."""
    slug: str
    index: int | None
    file: str
    messages: list[Message]
    state: str | None = None
    target: str | None = None
    error: str | None = None


@dataclass
class Snapshot:
    """A session at commit ``sha``: ``layout`` is ``threads`` (per-thread files), ``doc`` (one legacy doc) or
    ``empty``; ``emoji`` maps a custom emoji's name to its file in the tree."""
    sha: str
    layout: str
    threads: list[SnapThread]
    emoji: dict[str, str] = field(default_factory=dict)


def _channel_label(state: dict, channel: str | None, thread_ts: str | None) -> str | None:
    if channel is None:
        return None
    name = (state.get('channel_names') or {}).get(channel)
    label = f'#{name}' if name else channel
    return f'{label} (reply)' if thread_ts else label


def _thread_meta(state: dict, slug: str) -> tuple[str | None, str | None, dict[str, list[str]]]:
    """``(state, target label, {remote: message ids})`` for ``slug`` from a commit's ``thrds.yml`` (or legacy
    ``thrds.json``, whose entries spell pointers ``staging_ts`` / ``target`` / ``posted_ts`` / ``posted_msg_ts``)."""
    entry = (state.get('threads') or {}).get(slug)
    if isinstance(entry, dict):
        remotes = entry.get('remotes') or {}
        prod = dict(remotes.get('prod') or {})
        staging = dict(remotes.get('staging') or {})
        if entry.get('posted_msg_ts'):
            prod['msg_ts'] = entry['posted_msg_ts']
        if isinstance(entry.get('target'), dict):
            prod.setdefault('channel', entry['target'].get('channel'))
            prod.setdefault('thread_ts', entry['target'].get('thread_ts'))
        channel = prod.get('channel') or state.get('prod_channel')
        ids = {name: list(p.get('msg_ts') or []) for name, p in (('prod', prod), ('staging', staging))}
        return entry.get('state', 'draft'), _channel_label(state, channel, prod.get('thread_ts')), ids
    posted = [c for c, by in (state.get('prod_threads') or {}).items() if slug in by]
    if posted:
        return 'posted', _channel_label(state, posted[0], None), {}
    if state.get('doc_path') is not None:
        return 'draft', _channel_label(state, state.get('prod_channel'), None), {}
    return None, None, {}


def _messages(thread: DocThread, fm: Frontmatter, ids: dict[str, list[str]]) -> list[Message]:
    ours = [i for i, m in enumerate(thread.messages) if m.author is None]
    msg_ids: dict[int, list[str]] = {}
    for remote, ts in ids.items():
        if ts and len(ts) == len(ours):
            for i, t in zip(ours, ts):
                msg_ids.setdefault(i, []).append(f'{remote}:{t}')
    out = []
    for i, m in enumerate(thread.messages):
        sender = icon = None
        if m.author is not None:
            sender = f'@{m.author}'
        else:
            ref = fm.op_sender if i == 0 else m.sender
            if ref is not None:
                p = fm.senders.get(ref)
                sender = (p.name if p is not None and p.name else ref)
                if p is not None:
                    icon = p.icon_url or p.icon_emoji
        out.append(Message(
            md=m.content, blocks=parse_blocks(m.content), sender=sender, icon=icon, ids=tuple(msg_ids.get(i, ())),
        ))
    return out


@dataclass
class _Parsed:
    """A thread file parsed, before ``thrds.yml``'s meta is applied: cached by blob id, since most files don't change
    from one commit to the next."""
    thread: DocThread | None
    frontmatter: Frontmatter
    error: str | None = None
    text: str = ''


def _parse(text: str, slug: str) -> _Parsed:
    try:
        parsed = parse_thread(text, slug=slug)
    except ValueError as e:
        return _Parsed(thread=None, frontmatter=Frontmatter(), error=str(e), text=text)
    return _Parsed(thread=parsed.thread, frontmatter=parsed.frontmatter)


def _thread(slug: str, index: int | None, file: str, parsed: _Parsed, state: dict) -> SnapThread:
    st, target, ids = _thread_meta(state, slug)
    if parsed.thread is None:
        return SnapThread(
            slug=slug, index=index, file=file, state=st, target=target, error=parsed.error,
            messages=[Message(md=parsed.text, blocks=parse_blocks(parsed.text))],
        )
    return SnapThread(
        slug=slug, index=index, file=file, state=st, target=target,
        messages=_messages(parsed.thread, parsed.frontmatter, ids),
    )


def _legacy_threads(text: str, file: str, state: dict) -> list[SnapThread]:
    """A legacy doc split the way ``migrate`` splits it: its preamble as thread ``preamble`` (index 0), then each
    ``=== slug`` thread at its 1-based position. An unslugged thread is ``thread-<position>``."""
    parsed = parse_doc(text)
    fm = Frontmatter(senders=parsed.frontmatter.senders)
    out = []
    if parsed.doc.preamble:
        t = DocThread(messages=[DocMessage(content=parsed.doc.preamble)], slug=PREAMBLE_SLUG)
        out.append(_thread(PREAMBLE_SLUG, PREAMBLE_INDEX, file, _parse(serialize_thread(t, fm), PREAMBLE_SLUG), state))
    for i, t in enumerate(parsed.doc.threads, start=1):
        slug = t.slug or f'thread-{i}'
        text_i = serialize_thread(DocThread(messages=t.messages, slug=slug), fm)
        out.append(_thread(slug, i, file, _parse(text_i, slug), state))
    return out


# --- alignment -------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Pair:
    """One output row of an alignment: ``a`` / ``b`` index the two sides (``None``: absent there); ``moved`` marks a
    pair whose relative order changed."""
    a: int | None
    b: int | None
    moved: bool = False


def _lis(seq: list[int]) -> set[int]:
    """Positions in ``seq`` of one longest increasing subsequence."""
    tails: list[int] = []
    tails_at: list[int] = []
    prev = [-1] * len(seq)
    for pos, v in enumerate(seq):
        k = bisect.bisect_left(tails, v)
        if k == len(tails):
            tails.append(v)
            tails_at.append(pos)
        else:
            tails[k] = v
            tails_at[k] = pos
        prev[pos] = tails_at[k - 1] if k > 0 else -1
    out = set()
    pos = tails_at[-1] if tails_at else -1
    while pos >= 0:
        out.add(pos)
        pos = prev[pos]
    return out


def align(
    a_keys: Sequence[str],
    b_keys: Sequence[str],
    sim: Callable[[int, int], float | None],
    *,
    a_ids: Sequence[Sequence[str]] | None = None,
    b_ids: Sequence[Sequence[str]] | None = None,
) -> list[Pair]:
    """Pair up two sequences, in B's order with A-only items placed after their A-side predecessor.

    1. Items sharing an id pair first (each id must be unique on its side).
    2. The rest by longest common subsequence of keys; inside each run of differing items, items pair in order
       when ``sim`` gives a score (``None``: they don't pair), each B item with its highest-scoring A item.
    3. Still-unpaired items with equal keys pair as moves.

    A pair is ``moved`` when it's outside one longest run of pairs whose A order matches B order.
    """
    b_of: dict[int, int] = {}
    if a_ids is not None and b_ids is not None:
        b_by_id: dict[str, int] = {}
        dup = set()
        for j, ids in enumerate(b_ids):
            for x in ids:
                if x in b_by_id:
                    dup.add(x)
                b_by_id[x] = j
        used = set()
        for i, ids in enumerate(a_ids):
            for x in ids:
                j = b_by_id.get(x)
                if j is not None and x not in dup and j not in used:
                    b_of[i] = j
                    used.add(j)
                    break
    ra = [i for i in range(len(a_keys)) if i not in b_of]
    taken = set(b_of.values())
    rb = [j for j in range(len(b_keys)) if j not in taken]
    sm = SequenceMatcher(None, [a_keys[i] for i in ra], [b_keys[j] for j in rb], autojunk=False)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == 'equal':
            for k in range(i2 - i1):
                b_of[ra[i1 + k]] = rb[j1 + k]
        elif tag == 'replace':
            lo = i1
            for jj in range(j1, j2):
                best: float | None = None
                best_i = None
                for ii in range(lo, i2):
                    s = sim(ra[ii], rb[jj])
                    if s is not None and (best is None or s > best):
                        best, best_i = s, ii
                if best_i is not None:
                    b_of[ra[best_i]] = rb[jj]
                    lo = best_i + 1
    taken = set(b_of.values())
    left_a = [i for i in range(len(a_keys)) if i not in b_of]
    for j in range(len(b_keys)):
        if j in taken:
            continue
        for i in left_a:
            if a_keys[i] == b_keys[j]:
                b_of[i] = j
                left_a.remove(i)
                break
    a_of = {j: i for i, j in b_of.items()}
    in_order = [a_of[j] for j in range(len(b_keys)) if j in a_of]
    keep = {in_order[p] for p in _lis(in_order)}
    rows: list[Pair] = []
    for j in range(len(b_keys)):
        i = a_of.get(j)
        rows.append(Pair(a=i, b=j, moved=i is not None and i not in keep))
    for i in sorted(i for i in range(len(a_keys)) if i not in b_of):
        at = 0
        for k, r in enumerate(rows):
            if r.a is not None and r.a < i and not r.moved:
                at = k + 1
        rows.insert(at, Pair(a=i, b=None))
    return rows


def _pairs(matched: int, la: int, lb: int) -> bool:
    """Whether two texts of ``la`` and ``lb`` words sharing ``matched`` are one edited item (see ``SIMILARITY``)."""
    short = min(la, lb)
    return 2 * matched >= SIMILARITY * (la + lb) or (short >= MIN_CONTAINED_WORDS and matched >= CONTAINMENT * short)


def _similarity(a: str, b: str) -> float | None:
    """``difflib``'s ratio over words when ``a`` and ``b`` pair as one edited item, else ``None``."""
    wa, wb = a.split(), b.split()
    if not wa and not wb:
        return 1.0
    # The words both sides have, ignoring order: an upper bound on the matched count, cheaper than matching.
    if not _pairs(sum((Counter(wa) & Counter(wb)).values()), len(wa), len(wb)):
        return None
    matched = sum(m.size for m in SequenceMatcher(None, wa, wb, autojunk=False).get_matching_blocks())
    if not _pairs(matched, len(wa), len(wb)):
        return None
    return 2 * matched / (len(wa) + len(wb))


# --- inline (word) diffs ---------------------------------------------------------------------------------------------


# A word or a run of punctuation with the spaces after it, a newline, or leading spaces.
_TOKEN_RE = re.compile(r'(?:\w+|[^\w\s]+)[ \t]*|\n|[ \t]+')


def _tokens(els: list[dict], prefix: str = '', ws: bool = False) -> list[tuple[dict, str]]:
    """``(element, key)`` per token: text elements split into words (each keeping its style), other elements whole.
    Keys ignore the amount of trailing whitespace unless ``ws``."""
    out: list[tuple[dict, str]] = []
    if prefix:
        out.append(({'type': 'text', 'text': prefix, 'prefix': True}, json.dumps(['p', prefix if ws else prefix.strip()])))
    for el in els:
        if el['type'] != 'text':
            out.append((el, json.dumps(el, sort_keys=True, ensure_ascii=False)))
            continue
        for m in _TOKEN_RE.finditer(el['text']):
            tok = m.group(0)
            core = tok.rstrip(' \t')
            key_text = tok if ws else (core + (' ' if core != tok else '') if core else ' ')
            out.append(({**el, 'text': tok}, json.dumps(['t', el.get('style'), key_text], ensure_ascii=False)))
    return out


def _merge(segs: list[dict]) -> list[dict]:
    """Adjacent text segments with the same op, style and prefix-ness joined."""
    out: list[dict] = []
    for s in segs:
        p = out[-1] if out else None
        if (
            p is not None and s['type'] == 'text' == p['type'] and s['op'] == p['op']
            and s.get('style') == p.get('style') and s.get('prefix') == p.get('prefix')
        ):
            out[-1] = {**p, 'text': p['text'] + s['text']}
        else:
            out.append(s)
    return out


def _all(op: str, toks: list[tuple[dict, str]]) -> list[dict]:
    return _merge([{'op': op, **el} for el, _ in toks])


def inline_diff(a: list[tuple[dict, str]], b: list[tuple[dict, str]]) -> list[dict]:
    """Segments (elements with an ``op``: ``eq``, ``del``, ``ins``) turning token list ``a`` into ``b``. An equal run
    of three characters or fewer between two changes joins them, so a diff doesn't alternate word by word."""
    sm = SequenceMatcher(None, [k for _, k in a], [k for _, k in b], autojunk=False)
    ops = sm.get_opcodes()
    merged: list[list] = []
    for k, (tag, i1, i2, j1, j2) in enumerate(ops):
        short = tag == 'equal' and sum(len(_el_plain(el)) for el, _ in b[j1:j2]) <= 3
        if short and 0 < k < len(ops) - 1 and merged and merged[-1][0] != 'equal':
            merged[-1] = ['replace', merged[-1][1], i2, merged[-1][3], j2]
            continue
        if merged and merged[-1][0] != 'equal' and tag != 'equal':
            merged[-1] = ['replace', merged[-1][1], i2, merged[-1][3], j2]
            continue
        merged.append([tag, i1, i2, j1, j2])
    segs: list[dict] = []
    for tag, i1, i2, j1, j2 in merged:
        if tag == 'equal':
            segs += [{'op': 'eq', **el} for el, _ in b[j1:j2]]
        else:
            segs += [{'op': 'del', **el} for el, _ in a[i1:i2]]
            segs += [{'op': 'ins', **el} for el, _ in b[j1:j2]]
    return _merge(segs)


# --- block, message, thread and snapshot diffs -----------------------------------------------------------------------


def _cell_tokens(md: str, ws: bool) -> list[tuple[dict, str]]:
    return _tokens(elements(md), ws=ws)


def _table_diff(a: Block | None, b: Block | None, ws: bool) -> dict:
    """Columns aligned by header text, rows by content; each cell's segments, and an op per column, row and cell."""
    a_rows = a.rows if a is not None else []
    b_rows = b.rows if b is not None else []
    a_w = len(a_rows[0]) if a_rows else 0
    b_w = len(b_rows[0]) if b_rows else 0
    if a_rows and b_rows:
        ah, bh = a_rows[0], b_rows[0]
        cols = align(ah, bh, lambda i, j: _similarity(ah[i], bh[j]))
        if any(c.a is None or c.b is None for c in cols) and a_w == b_w:
            cols = [Pair(a=k, b=k) for k in range(b_w)]
    else:
        cols = [Pair(a=None, b=k) for k in range(b_w)] or [Pair(a=k, b=None) for k in range(a_w)]
    col_ops = ['ins' if c.a is None else 'del' if c.b is None else 'same' for c in cols]
    aligns = [
        (b.aligns[c.b] if c.b is not None and b is not None else a.aligns[c.a] if a is not None and c.a is not None else None)
        for c in cols
    ]

    def row_key(row: list[str]) -> str:
        return json.dumps(row, ensure_ascii=False)

    a_body, b_body = a_rows[1:], b_rows[1:]
    row_pairs = [Pair(a=0 if a_rows else None, b=0 if b_rows else None)] + [
        Pair(a=None if p.a is None else p.a + 1, b=None if p.b is None else p.b + 1, moved=p.moved)
        for p in align(
            [row_key(r) for r in a_body], [row_key(r) for r in b_body],
            lambda i, j: _similarity(' '.join(a_body[i]), ' '.join(b_body[j])),
        )
    ]
    rows = []
    for rp in row_pairs:
        if rp.a is None and rp.b is None:
            continue
        cells = []
        for c in cols:
            ac = a_rows[rp.a][c.a] if rp.a is not None and c.a is not None else None
            bc = b_rows[rp.b][c.b] if rp.b is not None and c.b is not None else None
            if ac is None and bc is None:
                cells.append({'op': 'same', 'segs': []})
            elif ac is None:
                cells.append({'op': 'ins', 'segs': _all('ins', _cell_tokens(bc, ws))})
            elif bc is None:
                cells.append({'op': 'del', 'segs': _all('del', _cell_tokens(ac, ws))})
            else:
                segs = inline_diff(_cell_tokens(ac, ws), _cell_tokens(bc, ws))
                cells.append({'op': 'same' if all(s['op'] == 'eq' for s in segs) else 'edit', 'segs': segs})
        op = 'ins' if rp.a is None else 'del' if rp.b is None else (
            'same' if all(c['op'] == 'same' for c in cells) else 'edit'
        )
        rows.append({'op': op, 'header': rp.b == 0 if rp.b is not None else rp.a == 0, 'moved': rp.moved, 'cells': cells})
    return {'cols': col_ops, 'aligns': aligns, 'rows': rows}


def _image(b: Block | None) -> dict | None:
    return None if b is None else {'url': b.url, 'alt': b.alt}


def block_diff(a: Block | None, b: Block | None, ws: bool = False) -> dict:
    """One block's change (``op``: ``same``, ``edit``, ``ins``, ``del``) with what renders it: prose ``segs`` (an
    item's nesting ``level`` too, ``[before, after]`` when it changed), code ``lines``, a ``table``, or an image's ``a`` /
    ``b``."""
    blk = b if b is not None else a
    assert blk is not None
    if a is None:
        op = 'ins'
    elif b is None:
        op = 'del'
    else:
        op = 'same' if a.key(ws) == b.key(ws) else 'edit'
    out: dict = {'op': op, 'kind': blk.kind}
    if blk.kind == 'item':
        out['level'] = [a.level, b.level] if a is not None and b is not None and a.level != b.level else blk.level
    if blk.kind in PROSE_KINDS:
        at = _tokens(a.els, a.prefix, ws) if a is not None else []
        bt = _tokens(b.els, b.prefix, ws) if b is not None else []
        out['segs'] = _all('ins', bt) if a is None else _all('del', at) if b is None else inline_diff(at, bt)
    elif blk.kind == 'code':
        out['lang'] = blk.lang
        al = a.lines if a is not None else []
        bl = b.lines if b is not None else []
        norm = (lambda s: s) if ws else (lambda s: s.rstrip())
        sm = SequenceMatcher(None, [norm(x) for x in al], [norm(x) for x in bl], autojunk=False)
        lines = []
        for tag, i1, i2, j1, j2 in sm.get_opcodes():
            if tag == 'equal':
                lines += [{'op': 'eq', 'text': x} for x in bl[j1:j2]]
            else:
                lines += [{'op': 'del', 'text': x} for x in al[i1:i2]]
                lines += [{'op': 'ins', 'text': x} for x in bl[j1:j2]]
        out['lines'] = lines
    elif blk.kind == 'table':
        out['table'] = _table_diff(a, b, ws)
    elif blk.kind == 'image':
        out['a'], out['b'] = _image(a), _image(b)
    else:
        out['md'] = blk.md
    return out


def _block_sim(a: list[Block], b: list[Block]) -> Callable[[int, int], float | None]:
    return lambda i, j: _similarity(a[i].plain(), b[j].plain()) if a[i].kind == b[j].kind else None


def _word_ratio(a: str, b: str) -> float:
    """``difflib``'s ratio over the words of ``a`` and ``b``."""
    wa, wb = a.split(), b.split()
    if not wa or not wb:
        return 0.0
    matched = sum(m.size for m in SequenceMatcher(None, wa, wb, autojunk=False).get_matching_blocks())
    return 2 * matched / (len(wa) + len(wb))


def _body(b: Block) -> str:
    """A prose block's text without its marker, so two items don't share a word for their ``-``."""
    return ''.join(_el_plain(e) for e in b.els)


def _word_pairs(dels: list[Block], inss: list[Block]) -> list[tuple[int, int]]:
    """Index pairs ``(i, j)`` of a run's removed and added blocks that pair for word highlights: same prose kind, word
    ratio at least `WORD_SIMILARITY`, in order on both sides, maximizing the summed ratio."""
    n, m = len(dels), len(inss)
    sim = [[
        r if dels[i].kind == inss[j].kind and dels[i].kind in PROSE_KINDS
        and (r := _word_ratio(_body(dels[i]), _body(inss[j]))) >= WORD_SIMILARITY else None
        for j in range(m)
    ] for i in range(n)]
    best = [[0.0] * (m + 1) for _ in range(n + 1)]
    for i in range(n - 1, -1, -1):
        for j in range(m - 1, -1, -1):
            r = sim[i][j]
            best[i][j] = max(best[i + 1][j], best[i][j + 1], best[i + 1][j + 1] + r if r is not None else 0.0)
    out: list[tuple[int, int]] = []
    i = j = 0
    while i < n and j < m:
        r = sim[i][j]
        if r is not None and best[i][j] == best[i + 1][j + 1] + r:
            out.append((i, j))
            i, j = i + 1, j + 1
        elif best[i][j] == best[i + 1][j]:
            i += 1
        else:
            j += 1
    return out


def _attach_words(pairs: list[Pair], ab: list[Block], bb: list[Block], blocks: list[dict], ws: bool) -> None:
    """Give each run of removed and added blocks' word pairs (`_word_pairs`) ``words``: the inline diff of the two."""
    k = 0
    while k < len(pairs):
        end = k
        while end < len(pairs) and (pairs[end].a is None) != (pairs[end].b is None):
            end += 1
        if end == k:
            k += 1
            continue
        dels = [x for x in range(k, end) if pairs[x].b is None]
        inss = [x for x in range(k, end) if pairs[x].a is None]
        for i, j in _word_pairs([ab[pairs[x].a] for x in dels], [bb[pairs[x].b] for x in inss]):
            a, b = ab[pairs[dels[i]].a], bb[pairs[inss[j]].b]
            words = inline_diff(_tokens(a.els, a.prefix, ws), _tokens(b.els, b.prefix, ws))
            blocks[dels[i]]['words'] = blocks[inss[j]]['words'] = words
        k = end


def message_diff(a: Message | None, b: Message | None, ws: bool = False) -> dict:
    """One message's change, block by block; ``sender`` is ``[before, after]`` when it changed, else the sender."""
    if a is None and b is None:
        raise ValueError('message_diff needs at least one side')
    ab = a.blocks if a is not None else []
    bb = b.blocks if b is not None else []
    pairs = align([x.key(ws) for x in ab], [x.key(ws) for x in bb], _block_sim(ab, bb))
    blocks = [block_diff(ab[p.a] if p.a is not None else None, bb[p.b] if p.b is not None else None, ws) for p in pairs]
    _attach_words(pairs, ab, bb, blocks, ws)
    if a is None:
        op = 'ins'
    elif b is None:
        op = 'del'
    else:
        op = 'same' if a.key(ws) == b.key(ws) else 'edit'
    out: dict = {'op': op, 'blocks': blocks}
    if a is not None and b is not None and a.sender != b.sender:
        out['sender'] = [a.sender, b.sender]
    else:
        out['sender'] = (b if b is not None else a).sender
    m = b if b is not None else a
    out['icon'] = m.icon
    out['ids'] = list(m.ids)
    return out


def _thread_sides(t: SnapThread | None) -> dict:
    return {} if t is None else {'index': t.index, 'file': t.file, 'state': t.state, 'target': t.target}


def thread_diff(a: SnapThread | None, b: SnapThread | None, ws: bool = False) -> dict:
    """One thread's change: ``op`` (``same``, ``edit``, ``ins``, ``del``) from its messages; ``events`` for what
    isn't content (``rename``, ``renumber``, ``state``, ``target``); ``messages`` aligned by id, then order and
    similarity, each with its ``a`` / ``b`` index and ``moved``."""
    am = a.messages if a is not None else []
    bm = b.messages if b is not None else []
    pairs = align(
        [m.key(ws) for m in am], [m.key(ws) for m in bm],
        lambda i, j: _similarity(am[i].plain(), bm[j].plain()),
        a_ids=[m.ids for m in am], b_ids=[m.ids for m in bm],
    )
    messages = []
    for p in pairs:
        d = message_diff(am[p.a] if p.a is not None else None, bm[p.b] if p.b is not None else None, ws)
        messages.append({**d, 'a': p.a, 'b': p.b, 'moved': p.moved})
    events = []
    if a is not None and b is not None:
        if a.slug != b.slug:
            events.append({'type': 'rename', 'from': a.slug, 'to': b.slug})
        if a.index != b.index and a.index is not None and b.index is not None:
            events.append({'type': 'renumber', 'from': a.index, 'to': b.index})
        for k in ('state', 'target'):
            if getattr(a, k) != getattr(b, k):
                events.append({'type': k, 'from': getattr(a, k), 'to': getattr(b, k)})
    if a is None:
        op = 'ins'
    elif b is None:
        op = 'del'
    else:
        op = 'same' if all(m['op'] == 'same' and not m['moved'] for m in messages) else 'edit'
    t = b if b is not None else a
    assert t is not None
    out = {
        'slug': t.slug, 'op': op, 'events': events, 'messages': messages,
        'before': _thread_sides(a), 'after': _thread_sides(b),
    }
    if t.error is not None:
        out['error'] = t.error
    return out


def renames(repo: Path, a: str, b: str) -> dict[str, str]:
    """Thread slugs git sees renamed from ``a`` to ``b`` (old → new)."""
    if a == EMPTY_TREE:
        return {}
    out = _git(repo, 'diff', '--name-status', '-M', '-z', a, b)
    parts = out.split('\0')
    found = {}
    i = 0
    while i < len(parts):
        status = parts[i]
        if not status:
            i += 1
            continue
        if status.startswith(('R', 'C')):
            old, new = parts[i + 1], parts[i + 2]
            po, pn = parse_thread_filename(old), parse_thread_filename(new)
            if status.startswith('R') and po and pn and po[1] != pn[1]:
                found[po[1]] = pn[1]
            i += 3
        else:
            i += 2
    return found


def diff(a: Snapshot, b: Snapshot, renamed: dict[str, str] | None = None, ws: bool = False) -> dict:
    """Snapshot ``a`` → ``b``: ``layout`` ``[before, after]`` when it changed, ``threads`` aligned by slug (``renamed``
    pairs an old slug with its new one), and ``summary``."""
    renamed = renamed or {}
    a_slugs = [t.slug for t in a.threads]
    b_slugs = [t.slug for t in b.threads]
    pairs = align(
        a_slugs, b_slugs, lambda i, j: 0.0,
        a_ids=[[f'slug:{renamed.get(s, s)}'] for s in a_slugs], b_ids=[[f'slug:{s}'] for s in b_slugs],
    )
    threads = [
        thread_diff(a.threads[p.a] if p.a is not None else None, b.threads[p.b] if p.b is not None else None, ws)
        for p in pairs
    ]
    out: dict = {'a': a.sha, 'b': b.sha, 'threads': threads, 'emoji': {
        **{n: {'sha': a.sha, 'file': f} for n, f in a.emoji.items()},
        **{n: {'sha': b.sha, 'file': f} for n, f in b.emoji.items()},
    }}
    if a.layout != b.layout and a.layout != 'empty':
        out['layout'] = [a.layout, b.layout]
    out['summary'] = summary(out)
    return out


def _count(n: int, what: str) -> str:
    return f"{n} {what}{'' if n == 1 else 's'}"


def summary(d: dict) -> str:
    """One line for a diff: ``w2: 2 messages edited · pto: +1 message``."""
    parts: list[str] = []
    if d.get('layout') == ['doc', 'threads']:
        parts.append('split into per-thread files')
    threads = d['threads']
    if threads and all(t['op'] == 'ins' for t in threads):
        return f"{_count(len(threads), 'thread')}: {', '.join(t['slug'] for t in threads)}"
    both = [t for t in threads if t['op'] not in ('ins', 'del')]
    shared = set.intersection(*(
        {(e['type'], e['from'], e['to']) for e in t['events'] if e['type'] in ('state', 'target')} for t in both
    )) if len(both) > 1 else set()
    for kind, frm, to in sorted(shared, key=str):
        parts.append(f"all threads: {kind} {frm or '–'} → {to or '–'}")
    for t in threads:
        if t['op'] == 'ins':
            n = len(t['messages'])
            parts.append(f"+{t['slug']} ({_count(n, 'message')})")
            continue
        if t['op'] == 'del':
            parts.append(f"-{t['slug']}")
            continue
        label = t['slug']
        bits = []
        for e in t['events']:
            if e['type'] == 'rename':
                label = f"{e['from']} → {e['to']}"
            elif e['type'] == 'renumber':
                bits.append(f"moved {e['from']:02d} → {e['to']:02d}")
            elif (e['type'], e['from'], e['to']) not in shared:
                bits.append(f"{e['type']} {e['from'] or '–'} → {e['to'] or '–'}")
        ms = t['messages']
        edited = sum(m['op'] == 'edit' for m in ms)
        added = sum(m['op'] == 'ins' for m in ms)
        removed = sum(m['op'] == 'del' for m in ms)
        moved = sum(m['moved'] for m in ms)
        if edited:
            bits.append(f"{_count(edited, 'message')} edited")
        if added:
            bits.append(f"+{_count(added, 'message')}")
        if removed:
            bits.append(f"-{_count(removed, 'message')}")
        if moved:
            bits.append(f"{_count(moved, 'message')} moved")
        if bits:
            parts.append(f"{label}: {', '.join(bits)}")
        elif label != t['slug']:
            parts.append(label)
    return ' · '.join(parts) or 'no content changes'


# --- a session, with caching -----------------------------------------------------------------------------------------


class Session:
    """A session repo's history, with snapshots and diffs cached by sha (commits are immutable) and parsed thread
    files by blob id."""

    def __init__(self, repo: Path, doc_hint: str | None = None):
        self.repo = repo
        self.doc_hint = doc_hint
        self.git = GitReader(repo)
        self._snaps: dict[str, Snapshot] = {}
        self._diffs: dict[tuple[str, str, bool], dict] = {}
        self._parsed: dict[tuple[str, str], _Parsed] = {}

    def close(self) -> None:
        self.git.close()

    def parent(self, sha: str) -> str:
        """``sha``'s first parent, or the empty tree for a root commit."""
        r = self.git.read(sha)
        if r is None or r[0] != 'commit':
            raise VersionsError(f"no commit {sha}")
        m = re.search(rb'^parent ([0-9a-f]+)$', r[1], re.M)
        return m.group(1).decode() if m else EMPTY_TREE

    def blob(self, sha: str, path: str) -> bytes:
        """The file ``path`` at commit ``sha``."""
        return self.git.blob(f'{sha}:{path}')

    def _state(self, sha: str, names: dict[str, str]) -> dict:
        for name, load in (('thrds.yml', yaml.safe_load), ('thrds.json', json.loads)):
            if name in names:
                data = load(self.git.blob(names[name]).decode())
                return data if isinstance(data, dict) else {}
        return {}

    def state(self, sha: str) -> dict:
        """``thrds.yml`` (or legacy ``thrds.json``) at commit ``sha``; empty when the tree has neither."""
        return {} if sha == EMPTY_TREE else self._state(sha, self.git.tree(sha))

    def snapshot(self, sha: str) -> Snapshot:
        """The session at commit ``sha``. A session whose ``thrds.yml`` isn't tracked (capture) finds its doc by
        ``doc_hint``; a tree with neither thread files nor a known doc, but exactly one ``.md``, uses that."""
        if sha in self._snaps:
            return self._snaps[sha]
        if sha == EMPTY_TREE:
            snap = Snapshot(sha=sha, layout='empty', threads=[])
        else:
            snap = self._snapshot(sha)
        self._snaps[sha] = snap
        return snap

    def _snapshot(self, sha: str) -> Snapshot:
        names = self.git.tree(sha)
        state = self._state(sha, names)
        emoji: dict[str, str] = {}
        files = sorted((p, n) for n in names if (p := parse_thread_filename(n)) is not None)
        if files:
            threads = []
            for (index, slug), name in files:
                k = (names[name], slug)
                if k not in self._parsed:
                    text = self.git.blob(names[name]).decode()
                    parsed = _parse(text, slug)
                    parsed.text = text
                    self._parsed[k] = parsed
                parsed = self._parsed[k]
                emoji.update({m.group(1): m.group(2) for m in _EMOJI_IMG_RE.finditer(parsed.text)})
                threads.append(_thread(slug, index, name, parsed, state))
            return Snapshot(sha=sha, layout='threads', threads=threads, emoji=emoji)
        doc = state.get('doc_path') or self.doc_hint
        if doc not in names:
            mds = [n for n in names if n.endswith('.md') and n.lower() != 'readme.md']
            doc = mds[0] if len(mds) == 1 else None
        if doc is None:
            return Snapshot(sha=sha, layout='empty', threads=[])
        text = self.git.blob(names[doc]).decode()
        emoji.update({m.group(1): m.group(2) for m in _EMOJI_IMG_RE.finditer(text)})
        try:
            threads = _legacy_threads(text, doc, state)
        except ValueError as e:
            threads = [SnapThread(
                slug=Path(doc).stem, index=None, file=doc, error=str(e),
                messages=[Message(md=text, blocks=parse_blocks(text))],
            )]
        return Snapshot(sha=sha, layout='doc', threads=threads, emoji=emoji)

    def diff(self, a: str | None, b: str, ws: bool = False) -> dict:
        """``a`` → ``b``; ``a`` ``None`` is ``b``'s first parent (the empty tree for a root commit)."""
        if a is None:
            a = self.parent(b)
        k = (a, b, ws)
        if k not in self._diffs:
            sa, sb = self.snapshot(a), self.snapshot(b)
            # Only a change in the set of slugs can be a rename, so git's rename detection runs only then.
            slugs_changed = {t.slug for t in sa.threads} != {t.slug for t in sb.threads}
            self._diffs[k] = diff(sa, sb, renames(self.repo, a, b) if slugs_changed else {}, ws)
        return self._diffs[k]

    def timeline(self) -> list[dict]:
        """`revisions`, each with its ``summary`` against its first parent."""
        return [{**r.to_json(), 'summary': self.diff(r.parent, r.sha)['summary']} for r in revisions(self.repo)]

    def lines(self, a: str | None, b: str) -> list[dict]:
        """Per-file unified diffs of the raw files, ``a`` → ``b`` (renames detected)."""
        if a is None:
            a = self.parent(b)
        diff = ('diff', '-M', '--no-color', '--no-ext-diff')
        # Names from `--raw -z`, in the same order as the patches: a patch's own headers can't name a binary or
        # mode-only change, and quote unusual names.
        raw = _git(self.repo, *diff, '--raw', '-z', a, b).split('\0')
        names: list[tuple[str | None, str | None]] = []
        k = 0
        while k < len(raw) - 1:
            status = raw[k].split()[-1]
            if status[0] in 'RC':
                names.append((raw[k + 1], raw[k + 2]))
                k += 3
            else:
                path = raw[k + 1]
                names.append((None if status == 'A' else path, None if status == 'D' else path))
                k += 2
        out = _git(self.repo, *diff, '--src-prefix=a/', '--dst-prefix=b/', a, b)
        patches = [c for c in re.split(r'^(?=diff --git )', out, flags=re.M) if c.startswith('diff --git ')]
        if len(patches) != len(names):
            raise VersionsError(f'{len(patches)} patches for {len(names)} changed files')
        return [{'a': old, 'b': new, 'patch': patch} for (old, new), patch in zip(names, patches)]

    def history(self, sha: str, slug: str, index: int) -> list[dict]:
        """Message ``index`` of thread ``slug`` at ``sha``, followed back and forward along the first-parent chain
        from ``HEAD``: each revision where it was added or changed, with its diff from the previous version."""
        chain = [r for r in _first_parent_chain(revisions(self.repo))]
        pos = next((k for k, r in enumerate(chain) if r.sha == sha), None)
        if pos is None:
            raise VersionsError(f"{sha[:7]} isn't on HEAD's first-parent chain")
        found: list[tuple[str, str, int]] = []  # (sha, slug, index), oldest first
        s, i = slug, index
        for r in chain[pos:]:
            found.insert(0, (r.sha, s, i))
            t = _find_thread(self.diff(r.parent, r.sha), s)
            if t is None:
                break
            m = next((m for m in t['messages'] if m['b'] == i), None)
            if m is None or m['op'] == 'ins' or t['op'] == 'ins':
                break
            s = next((e['from'] for e in t['events'] if e['type'] == 'rename'), s)
            i = m['a']
        s, i = slug, index
        for r in reversed(chain[:pos]):
            t = _find_thread(self.diff(r.parent, r.sha), s, before=True)
            if t is None:
                break
            m = next((m for m in t['messages'] if m['a'] == i), None)
            if m is None or m['b'] is None:
                break
            s = t['slug']
            i = m['b']
            found.append((r.sha, s, i))
        by_sha = {r.sha: r for r in chain}
        out = []
        prev: Message | None = None
        for rsha, s, i in found:
            snap = self.snapshot(rsha)
            t = next(t for t in snap.threads if t.slug == s)
            msg = t.messages[i]
            if prev is not None and prev.key() == msg.key():
                continue
            r = by_sha[rsha]
            out.append({
                'sha': rsha, 'time': r.time, 'message': r.message, 'kind': r.kind, 'slug': s, 'index': i,
                'diff': message_diff(prev, msg),
            })
            prev = msg
        return out


def _first_parent_chain(revs: list[Revision]) -> list[Revision]:
    """``HEAD``'s first-parent chain, newest first."""
    by_sha = {r.sha: r for r in revs}
    out = []
    r = revs[0] if revs else None
    while r is not None:
        out.append(r)
        r = by_sha.get(r.parent) if r.parent else None
    return out


def _find_thread(d: dict, slug: str, before: bool = False) -> dict | None:
    """The thread diff for ``slug`` on the after side (the before side when ``before``)."""
    for t in d['threads']:
        if before:
            old = next((e['from'] for e in t['events'] if e['type'] == 'rename'), None)
            if (old or t['slug']) == slug and t['op'] != 'ins':
                return t
        elif t['slug'] == slug and t['op'] != 'del':
            return t
    return None


# --- text rendering (CLI) --------------------------------------------------------------------------------------------


def _el_md(el: dict) -> str:
    t = el['type']
    if t == 'text':
        s = el['text']
        style = el.get('style') or {}
        core, trail = s.rstrip(' \t\n'), s[len(s.rstrip(' \t\n')):]
        if core and not el.get('prefix'):
            if style.get('code'):
                core = f'`{core}`'
            if style.get('bold'):
                core = f'**{core}**'
            if style.get('italic'):
                core = f'_{core}_'
            if style.get('strike'):
                core = f'~~{core}~~'
        return core + trail
    if t == 'link':
        return f"[{el['text']}]({el['url']})" if el.get('text') else el['url']
    if t == 'emoji':
        return f":{el['name']}:"
    if t == 'user':
        return f"<@{el['user_id']}>"
    if t == 'channel':
        return f"<#{el['channel_id']}>"
    if t == 'usergroup':
        return f"<!subteam^{el['usergroup_id']}>"
    if t == 'broadcast':
        return f"<!{el['range']}>"
    return f"[{t}]"


def segs_text(segs: list[dict]) -> str:
    """Segments as Markdown with git's word-diff marks: ``[-removed-]{+added+}``, one mark per run."""
    out = []
    run_op, run = 'eq', []
    for s in segs + [{'op': 'end', 'type': 'text', 'text': ''}]:
        if s['op'] != run_op:
            text = ''.join(run)
            out.append(text if run_op == 'eq' else f'[-{text}-]' if run_op == 'del' else f'{{+{text}+}}' if text else '')
            run_op, run = s['op'], []
        run.append(_el_md(s))
    # Adjacent bold (or struck) elements: `**a****b**` reads as `**ab**`.
    return ''.join(out).replace('****', '').replace('~~~~', '')


def _block_text(blk: dict) -> list[str]:
    k = blk['kind']
    if k in PROSE_KINDS:
        text = segs_text(blk['segs'])
        if k == 'quote':
            return ['> ' + line for line in text.split('\n')]
        return text.split('\n')
    if k == 'code':
        mark = {'eq': ' ', 'del': '-', 'ins': '+'}
        return [f"```{blk['lang']}"] + [f"{mark[x['op']]}{x['text']}" for x in blk['lines']] + ['```']
    if k == 'table':
        mark = {'same': ' ', 'edit': '~', 'del': '-', 'ins': '+'}
        return [f"{mark[r['op']]}| " + ' | '.join(segs_text(c['segs']) for c in r['cells']) + ' |' for r in blk['table']['rows']]
    if k == 'image':
        a, b = blk['a'], blk['b']
        if a == b:
            return [f"![{b['alt']}]({b['url']})"]
        return [x for x in (a and f"[-![{a['alt']}]({a['url']})-]", b and f"{{+![{b['alt']}]({b['url']})+}}") if x]
    return [blk.get('md', '')]


def render_text(d: dict, full: bool = False) -> str:
    """A diff as text: each changed thread, its events, and each changed message's blocks with word-diff marks.
    Unchanged blocks in a changed message show as ``…`` unless ``full``."""
    out = [f"{d['a'][:7]}..{d['b'][:7]}  {d['summary']}"]
    if d.get('layout'):
        out.append(f"layout: {d['layout'][0]} → {d['layout'][1]}")
    labels = {'edit': 'edited', 'ins': 'added', 'del': 'removed', 'same': 'unchanged'}
    for t in d['threads']:
        if t['op'] == 'same' and not t['events'] and not full:
            continue
        side = t['after'] or t['before']
        out += ['', f"== {t['slug']} ({side['file']}): {labels[t['op']]}"]
        for e in t['events']:
            out.append(f"   {e['type']}: {e['from']} → {e['to']}")
        for m in t['messages']:
            if m['op'] == 'same' and not m['moved'] and not full:
                continue
            n = m['b'] if m['b'] is not None else m['a']
            what = labels[m['op']] + (', moved' if m['moved'] else '')
            sender = m['sender']
            who = f" as {sender[0]} → {sender[1]}" if isinstance(sender, list) else f' as {sender}' if sender else ''
            out.append(f"-- message {n + 1}{who}: {what}")
            elided = False
            for blk in m['blocks']:
                if blk['op'] == 'same' and m['op'] == 'edit' and not full:
                    if not elided:
                        out.append('   …')
                        elided = True
                    continue
                elided = False
                out += ['   ' + line if line else '' for line in _block_text(blk)]
    return '\n'.join(out) + '\n'
