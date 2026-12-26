"""`thrds ui [DIR]` (`specs/done/viewer-editing.md`, Phase 4): the sessions under a directory, found by their ``thrds.yml``,
summarized for the list page, and each served in the version viewer under ``/s/<path>/``."""
from __future__ import annotations

import http.client
import json
import os
import subprocess
import threading
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from thrds import ui
from thrds.ui import SessionIndex, find_sessions, make_ui_handler, session_env, summary
from thrds.versions import blob_id
from tests.test_versions import Repo

T0 = 1_798_000_000
POSTED = 'https://example.slack.com/archives/C0000000001/p1798000000000100'


def _state(**over) -> dict:
    return {'session_id': 'sess', 'platform': 'slack', **over}


def _repo(d: Path, files: dict, when: int, monkeypatch) -> Repo:
    d.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv('GIT_COMMITTER_DATE', f'{when} +0000')
    monkeypatch.setenv('GIT_AUTHOR_DATE', f'{when} +0000')
    r = Repo(d)
    r.commit('draft', files)
    return r


def test_find_sessions_skips_dot_dirs_vendored_dirs_and_a_sessions_own_subdirs(tmp_path):
    """A ``thrds.yml`` (or legacy ``thrds.json``) marks a session, git repo or not (`summary` says why one can't
    open); dot-dirs, ``node_modules`` and a session's subdirectories aren't entered."""
    for d, name in [
        ('a', 'thrds.yml'), ('a/sub', 'thrds.yml'), ('.hidden/s', 'thrds.yml'), ('node_modules/x', 'thrds.yml'),
        ('b/c', 'thrds.yml'), ('d', 'thrds.json'), ('e', 'README.md'),
    ]:
        (tmp_path / d).mkdir(parents=True, exist_ok=True)
        (tmp_path / d / name).write_text('{}\n')
    assert [p.relative_to(tmp_path).as_posix() for p in find_sessions(tmp_path)] == ['a', 'b/c', 'd']
    assert list(find_sessions(tmp_path / 'a')) == [tmp_path / 'a']


def test_a_slack_sessions_summary(tmp_path, monkeypatch):
    """Threads in file order, then the state's without a file; each one's lifecycle state, where it's staged, and its
    link once posted. ``edited``: the newest uncommitted session file."""
    d = tmp_path / 'slck' / 'launch'
    state = _state(staging_channel='D0000000001', threads={
        'alpha': {'state': 'posted', 'remotes': {
            'staging': {'ts': '1798000000.000050'},
            'prod': {'channel': 'C0000000001', 'ts': '1798000000.000100', 'url': POSTED},
        }},
        'beta': {'state': 'ready', 'remotes': {'staging': {'ts': '1798000000.000200'}}},
        'delta': {'state': 'dropped', 'remotes': {}},
    })
    _repo(d, {'thrds.yml': state, '01-alpha.md': 'A.\n', '02-beta.md': 'B.\n'}, T0, monkeypatch)
    (d / '03-gamma.md').write_text('New.\n')
    os.utime(d / '03-gamma.md', (T0 + 500, T0 + 500))
    assert summary(tmp_path, d) == {
        'path': 'slck/launch', 'name': 'launch', 'kind': 'slack', 'time': T0, 'edited': T0 + 500,
        'threads': [
            {'file': '01-alpha.md', 'slug': 'alpha', 'state': 'posted', 'staged': ['staging'], 'url': POSTED},
            {'file': '02-beta.md', 'slug': 'beta', 'state': 'ready', 'staged': ['staging'], 'url': None},
            {'file': '03-gamma.md', 'slug': 'gamma', 'state': 'draft', 'staged': [], 'url': None},
            {'file': None, 'slug': 'delta', 'state': 'dropped', 'staged': [], 'url': None},
        ],
        'doc': None, 'posted': None, 'error': None,
    }


def test_other_kinds_and_sessions_that_cant_open(tmp_path, monkeypatch):
    """A one-doc session shows its doc (and whether it's posted, where its state says); a session without history,
    or whose state doesn't parse, says why."""
    _repo(tmp_path / 'cap', {'talk.md': 'Hi.\n'}, T0, monkeypatch)
    (tmp_path / 'cap' / 'thrds.yml').write_text(json.dumps(_state(platform='capture', doc_path='talk.md')))
    (tmp_path / 'cap' / '.git' / 'info' / 'exclude').write_text('thrds.yml\n')  # as `thrds capture init` leaves it
    _repo(tmp_path / 'dsc', {'thrds.yml': _state(platform='discord', doc_path='post.md', discord_op_id='42'), 'post.md': 'P.\n'}, T0 + 1, monkeypatch)
    (tmp_path / 'bare').mkdir()
    (tmp_path / 'bare' / 'thrds.yml').write_text(json.dumps(_state()))
    (tmp_path / 'empty').mkdir()
    subprocess.run(['git', 'init', '-q'], cwd=tmp_path / 'empty', check=True)
    (tmp_path / 'empty' / 'thrds.yml').write_text(json.dumps(_state()))
    (tmp_path / 'bad').mkdir()
    (tmp_path / 'bad' / 'thrds.yml').write_text(json.dumps(_state(platform='myspace')))
    base = {'kind': None, 'time': None, 'edited': None, 'threads': [], 'doc': None, 'posted': None, 'error': None}
    got = {d: summary(tmp_path, tmp_path / d) for d in ('cap', 'dsc', 'bare', 'empty', 'bad')}
    assert got == {
        'cap': {**base, 'path': 'cap', 'name': 'cap', 'kind': 'capture', 'time': T0, 'doc': 'talk.md'},
        'dsc': {**base, 'path': 'dsc', 'name': 'dsc', 'kind': 'discord', 'time': T0 + 1, 'doc': 'post.md', 'posted': True},
        'bare': {**base, 'path': 'bare', 'name': 'bare', 'kind': 'slack', 'error': 'not a git repo: no history to show'},
        'empty': {**base, 'path': 'empty', 'name': 'empty', 'kind': 'slack', 'error': 'no commits yet'},
        'bad': {
            **base, 'path': 'bad', 'name': 'bad',
            'error': "unreadable thrds.yml: Invalid platform 'myspace'; must be one of ('slack', 'discord', 'bsky', 'mastodon', 'capture')",
        },
    }


@contextmanager
def _serving(index: SessionIndex, dist: Path):
    httpd = ThreadingHTTPServer(('127.0.0.1', 0), make_ui_handler(index, dist))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        yield httpd.server_address[1]
    finally:
        httpd.shutdown()
        index.close()


def _req(port: int, method: str, path: str, body: dict | None = None) -> tuple[int, str | None, str]:
    """A request as the page makes it (JSON, from its own origin), not following redirects: the status, the
    ``Location`` and the body."""
    c = http.client.HTTPConnection('127.0.0.1', port)
    headers = {'Content-Type': 'application/json', 'Origin': f'http://127.0.0.1:{port}'} if body is not None else {}
    c.request(method, path, body=None if body is None else json.dumps(body), headers=headers)
    r = c.getresponse()
    return r.status, r.getheader('Location'), r.read().decode()


def test_the_list_and_each_sessions_viewer(tmp_path, monkeypatch):
    """``/`` is the list page, ``/api/sessions`` what it lists (newest first); each session's page and endpoints are
    under ``/s/<path>/``, where an edit writes that session's files. A session's plans read its own environment: here,
    one without a token."""
    root = tmp_path / 'root'
    _repo(root / 'team' / 'one', {'thrds.yml': _state(), '01-a.md': 'A.\n'}, T0, monkeypatch)
    _repo(root / 'two', {'thrds.yml': _state(), '01-b.md': 'B.\n'}, T0 + 10, monkeypatch)
    dist = tmp_path / 'dist'
    dist.mkdir()
    (dist / 'index.html').write_text('viewer')
    (dist / 'sessions.html').write_text('list')
    (dist / 'versions.js').write_text('js')
    index = SessionIndex(root, send=True, env=lambda d: {})
    index.scan(background=False)
    with _serving(index, dist) as port:
        listed = json.loads(_req(port, 'GET', '/api/sessions')[2])
        got = [
            _req(port, 'GET', '/'),
            _req(port, 'GET', '/versions.js'),
            _req(port, 'GET', '/s/team/one'),
            _req(port, 'GET', '/s/team/one?view=slack'),
            _req(port, 'GET', '/s/team/one/'),
            _req(port, 'GET', '/s/nope/api/raw'),
        ]
        raws = [json.loads(_req(port, 'GET', f'/s/{p}/api/raw')[2])['session'] for p in ('team/one', 'two')]
        put = _req(port, 'PUT', '/s/team/one/api/thread/01-a.md', {'content': 'A, edited.\n', 'base': blob_id(b'A.\n', 20)})
        plan = _req(port, 'GET', '/s/two/api/plan')
    assert (listed['scanning'], [(s['path'], s['time']) for s in listed['sessions']]) == (False, [('two', T0 + 10), ('team/one', T0)])
    assert got == [
        (200, None, 'list'),
        (200, None, 'js'),
        (301, '/s/team/one/', ''),
        (301, '/s/team/one/?view=slack', ''),
        (200, None, 'viewer'),
        (404, None, '{"error": "no session at /s/nope/api/raw"}'),
    ]
    assert raws == ['one', 'two']
    assert (put[0], (root / 'team' / 'one' / '01-a.md').read_text(), (root / 'two' / '01-b.md').read_text()) == (200, 'A, edited.\n', 'B.\n')
    assert plan == (503, None, '{"error": "no Slack token: plans need THRDS_SLACK_TOKEN where the viewer runs"}')


def test_a_rescan_finds_new_sessions(tmp_path, monkeypatch):
    _repo(tmp_path / 'one', {'thrds.yml': _state()}, T0, monkeypatch)
    index = SessionIndex(tmp_path, send=False, env=lambda d: {})
    index.scan(background=False)
    before = index.paths()
    _repo(tmp_path / 'two', {'thrds.yml': _state()}, T0, monkeypatch)
    index.scan(background=False)
    assert (before, index.paths()) == ([tmp_path / 'one'], [tmp_path / 'one', tmp_path / 'two'])


@pytest.mark.parametrize('result, expected', [
    (subprocess.CompletedProcess([], 0, '{"ADDED": "1", "GONE": null, "KEPT": "2"}', ''), {'ADDED': '1', 'KEPT': '2'}),
    (subprocess.CompletedProcess([], 0, '', ''), {'GONE': 'x', 'KEPT': '1'}),
    (subprocess.CompletedProcess([], 1, '', 'direnv: error .envrc is blocked'), {'GONE': 'x', 'KEPT': '1'}),
    (FileNotFoundError('direnv'), {'GONE': 'x', 'KEPT': '1'}),
])
def test_a_sessions_environment_is_direnvs_there(tmp_path, monkeypatch, result, expected):
    """direnv's changes for the session's directory, applied to this process's environment; nothing to change, a
    refusal, or no direnv: this process's."""
    monkeypatch.setattr(os, 'environ', {'GONE': 'x', 'KEPT': '1'})
    calls = []

    def run(cmd, **kw):
        calls.append((cmd, kw['cwd']))
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(ui.subprocess, 'run', run)
    assert (session_env(tmp_path), calls) == (expected, [(['direnv', 'export', 'json'], tmp_path)])
