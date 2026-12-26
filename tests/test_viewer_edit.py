"""Editing a draft from the viewer (`specs/done/viewer-editing.md`, Phase 2): ``PUT /api/thread/<file>`` writes a thread file
the page edited, if it's still the one the page read; ``GET /api/edit`` says whether the page may.

The edits themselves (set, split, join, insert, delete, move: the file text each writes) are the TS engine's, tested in
`tests/versions/edit.test.ts` on the `ts` branch; the server only checks and writes what the page sends.
"""
from __future__ import annotations

import json
import os
import threading
import urllib.error
import urllib.request
from contextlib import contextmanager
from pathlib import Path

from thrds.versions import WORKTREE, Session, blob_id
from thrds.versions_view import serve
from tests.test_versions import Repo

THREAD = 'OP.\n\n+++\n\nOne reply, then another.\n'
SPLIT = 'OP.\n\n+++\n\nOne reply,\n\n+++\n\nthen another.\n'


@contextmanager
def _serving(d: Path, send: bool | None = None):
    session = Session(d)
    httpd = serve(session, 'demo', 0, dist_dir=d / 'no-dist', send=send)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        yield f'http://127.0.0.1:{httpd.server_address[1]}'
    finally:
        httpd.shutdown()
        session.close()


def _open(req: urllib.request.Request) -> tuple[int, dict]:
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def _put(base: str, file: str, body: dict, headers: dict | None = None) -> tuple[int, dict]:
    """``PUT /api/thread/<file>`` as the page sends it (JSON, from its own origin), with ``headers`` changed."""
    hs = {'Content-Type': 'application/json', 'Origin': base} | (headers or {})
    req = urllib.request.Request(f'{base}/api/thread/{file}', data=json.dumps(body).encode(), headers=hs, method='PUT')
    return _open(req)


def _session(tmp_path: Path) -> tuple[Repo, Path]:
    r = Repo(tmp_path)
    r.commit('draft', {'01-launch.md': THREAD})
    return r, tmp_path / '01-launch.md'


def _id(text: str) -> str:
    return blob_id(text.encode(), 20)


def test_an_edit_is_written_uncommitted(tmp_path):
    """The page's split lands in the file, which the next ``/api/raw`` shows as the working tree's revision; the
    answer is the file's new blob id, the page's next ``base``."""
    r, file = _session(tmp_path)
    os.chmod(file, 0o640)
    with _serving(tmp_path) as base:
        put = _put(base, '01-launch.md', {'content': SPLIT, 'base': _id(THREAD)})
        raw = _open(urllib.request.Request(f'{base}/api/raw'))[1]
    newest = raw['revisions'][0]
    assert put == (200, {'base': _id(SPLIT)})
    assert (file.read_text(), oct(file.stat().st_mode & 0o777)) == (SPLIT, '0o640')
    assert (newest['sha'], newest['parent'], raw['trees'][WORKTREE]['01-launch.md']) == (WORKTREE, r.shas[-1], _id(SPLIT))
    assert sorted(p.name for p in tmp_path.iterdir()) == ['.git', '01-launch.md']


def test_a_stale_edit_is_refused_with_whats_on_disk(tmp_path):
    """The file changed after the page read it (an editor, an agent, a `pull`): nothing is written, and the 409 carries
    the file as it is, to start again from; a file that's gone comes back as ``null``."""
    _, file = _session(tmp_path)
    elsewhere = 'OP, edited in a terminal.\n\n+++\n\nOne reply, then another.\n'
    file.write_text(elsewhere)
    with _serving(tmp_path) as base:
        stale = _put(base, '01-launch.md', {'content': SPLIT, 'base': _id(THREAD)})
        on_disk = file.read_text()
        file.unlink()
        gone = _put(base, '01-launch.md', {'content': SPLIT, 'base': _id(elsewhere)})
    assert (stale, on_disk) == (
        (409, {'error': '01-launch.md changed on disk since the page read it', 'content': elsewhere, 'base': _id(elsewhere)}),
        elsewhere,
    )
    assert (gone, file.exists()) == ((409, {'error': '01-launch.md changed on disk since the page read it', 'content': None, 'base': None}), False)


def test_an_edit_that_doesnt_parse_is_refused(tmp_path):
    _, file = _session(tmp_path)
    with _serving(tmp_path) as base:
        got = [
            _put(base, '01-launch.md', {'content': 'OP.\n\n+++\n\n+++\n\nTwo.\n', 'base': _id(THREAD)}),
            _put(base, '01-launch.md', {'content': 'OP.\n\n+++ nope\n\nTwo.\n', 'base': _id(THREAD)}),
            _put(base, 'thrds.yml', {'content': 'x: 1\n', 'base': _id('')}),
            _put(base, '..%2F01-launch.md', {'content': SPLIT, 'base': _id(THREAD)}),
            _put(base, '01-launch.md', {'content': SPLIT}),
        ]
    assert got == [
        (400, {'error': "bad request: Thread 'launch': reply 1 is empty"}),
        (400, {'error': "bad request: Thread 'launch': malformed reply delimiter '+++ nope' — use `+++`, `+++ @author` (foreign), or `+++ as <sender>` (custom sender)"}),
        (400, {'error': "bad request: not a thread file: 'thrds.yml'"}),
        (400, {'error': "bad request: not a thread file: '../01-launch.md'"}),
        (400, {'error': "bad request: 'base'"}),
    ]
    assert file.read_text() == THREAD


def test_no_edit_from_the_page_where_it_may_not(tmp_path):
    """Refused, with the file untouched: a server that doesn't allow writes (another address, without ``-e``), another
    origin, or a body that isn't JSON. ``/api/edit`` tells the page which."""
    _, file = _session(tmp_path)
    body = {'content': SPLIT, 'base': _id(THREAD)}
    with _serving(tmp_path, send=False) as base:
        off = (_open(urllib.request.Request(f'{base}/api/edit')), _put(base, '01-launch.md', body))
    with _serving(tmp_path) as base:
        on = _open(urllib.request.Request(f'{base}/api/edit'))
        foreign = _put(base, '01-launch.md', body, {'Origin': 'https://example.com'})
        form = _put(base, '01-launch.md', body, {'Content-Type': 'text/plain'})
    assert [off, on, foreign, form] == [
        ((200, {'edit': False}), (403, {'error': 'writes from the page are off: the server listens on another address than localhost, without `-e`'})),
        (200, {'edit': True}),
        (403, {'error': 'an edit from another origin (https://example.com)'}),
        (415, {'error': 'an edit is a JSON PUT'}),
    ]
    assert file.read_text() == THREAD
