"""`slck versions`: the viewer's HTTP API (`thrds.versions_view`) and the `log` / `diff` subcommands."""
from __future__ import annotations

import json
import re
import threading
import urllib.error
import urllib.request

import pytest
from click.testing import CliRunner

from thrds.cli import slack_cli
from thrds.versions import Session
from thrds.versions_view import serve
from tests.test_versions import build_demo


@pytest.fixture(scope='module')
def repo(tmp_path_factory):
    return build_demo(tmp_path_factory.mktemp('session'))


@pytest.fixture(scope='module')
def server(repo, tmp_path_factory):
    dist = tmp_path_factory.mktemp('dist')
    (dist / 'index.html').write_text('<!doctype html><title>viewer</title>\n')
    (dist / 'versions.js').write_text('// bundle\n')
    session = Session(repo.d)
    httpd = serve(session, 'demo', 0, dist_dir=dist)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    yield f'http://127.0.0.1:{httpd.server_address[1]}'
    httpd.shutdown()
    session.close()


def _get(url: str) -> tuple[int, str, str, bytes]:
    """``(status, content type, cache control, body)``."""
    try:
        with urllib.request.urlopen(url) as r:
            return r.status, r.headers['Content-Type'], r.headers['Cache-Control'], r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers['Content-Type'], e.headers['Cache-Control'], e.read()


def _json(url: str) -> tuple[int, dict]:
    status, _, _, body = _get(url)
    return status, json.loads(body)


def test_revisions(repo, server):
    status, body = _json(f'{server}/api/revisions')
    assert (status, body['session'], [(r['sha'], r['summary']) for r in body['revisions']]) == (200, 'demo', [
        (repo.shas[5], 'alpha → alpha2'),
        (repo.shas[4], 'alpha: state draft → posted, target – → #general'),
        (repo.shas[3], 'beta: moved 02 → 01 · alpha: moved 01 → 02'),
        (repo.shas[2], 'alpha: 2 messages edited · beta: +1 message'),
        (repo.shas[1], 'split into per-thread files'),
        (repo.shas[0], '3 threads: preamble, alpha, beta'),
    ])


def test_diff_defaults_to_the_parent_and_is_immutable_when_both_shas_are_given(repo, server):
    a, b = repo.shas[1], repo.shas[2]
    s1, _, cache1, body1 = _get(f'{server}/api/diff?b={b[:7]}')
    s2, _, cache2, body2 = _get(f'{server}/api/diff?a={a}&b={b}')
    d = json.loads(body1)
    assert (s1, s2, cache1, cache2, d['a'], d['b'], d['summary'], body1 == body2) == (
        200, 200, 'no-store', 'public, max-age=31536000, immutable', a, b,
        'alpha: 2 messages edited · beta: +1 message', True,
    )


def test_snapshot_renders_every_block_unchanged(repo, server):
    status, body = _json(f'{server}/api/snapshot/{repo.shas[2]}')
    beta = body['threads'][2]
    assert (status, body['layout'], beta['slug'], [(m['op'], [b['segs'] for b in m['blocks']]) for m in beta['messages']]) == (
        200, 'threads', 'beta', [
            ('same', [[{'op': 'eq', 'type': 'text', 'text': 'Beta OP.'}]]),
            ('same', [[{'op': 'eq', 'type': 'text', 'text': 'Beta reply.'}]]),
        ],
    )


def test_lines(repo, server):
    status, body = _json(f'{server}/api/lines?b={repo.shas[3]}')
    assert (status, [(f['a'], f['b']) for f in body['files']]) == (
        200, [('02-beta.md', '01-beta.md'), ('01-alpha.md', '02-alpha.md')],
    )


def test_history(repo, server):
    status, body = _json(f'{server}/api/history?sha={repo.shas[5]}&slug=alpha2&i=1')
    assert (status, [v['sha'] for v in body['versions']]) == (200, [repo.shas[0], repo.shas[2]])


def test_blob(repo, server):
    status, ctype, cache, body = _get(f'{server}/api/blob/{repo.shas[2]}/00-preamble.md')
    assert (status, ctype, cache, body) == (200, 'text/markdown', 'public, max-age=31536000, immutable', b'Intro line.\n')


@pytest.mark.parametrize('path, status, error', [
    ('/api/diff?b=--output=x', 404, "not a revision: '--output=x'"),
    ('/api/diff?b=deadbeef', 404, None),
    ('/api/blob/HEAD/..%2Fx', 400, "bad request: not a session file: '../x'"),
    ('/api/diff', 400, "bad request: 'b'"),
    ('/api/nope', 404, 'no endpoint /api/nope'),
])
def test_bad_requests(server, path, status, error):
    got_status, body = _json(f'{server}{path}')
    assert (got_status, body['error'] if error is not None else None) == (status, error)


def test_static_and_deep_links(server):
    assert [_get(f'{server}{p}')[:2] + (_get(f'{server}{p}')[3],) for p in ('/', '/versions.js', '/some/deep/link')] == [
        (200, 'text/html; charset=utf-8', b'<!doctype html><title>viewer</title>\n'),
        (200, 'text/javascript; charset=utf-8', b'// bundle\n'),
        (200, 'text/html; charset=utf-8', b'<!doctype html><title>viewer</title>\n'),
    ]


# --- CLI ---


def test_log(repo, monkeypatch):
    monkeypatch.chdir(repo.d)
    r = CliRunner().invoke(slack_cli, ['versions', 'log', '-n', '3'])
    lines = [re.sub(r'\d{4}-\d\d-\d\d \d\d:\d\d', '<date>', line) for line in r.output.splitlines()]
    assert (r.exit_code, lines) == (0, [
        f'{repo.shas[5][:7]}  <date>  edit     alpha → alpha2  (HEAD)',
        f'{repo.shas[4][:7]}  <date>  promote  alpha: state draft → posted, target – → #general',
        f'{repo.shas[3][:7]}  <date>  reorder  beta: moved 02 → 01 · alpha: moved 01 → 02',
    ])


def test_diff_range(repo, monkeypatch):
    monkeypatch.chdir(repo.d)
    a, b = repo.shas[2], repo.shas[4]
    r = CliRunner().invoke(slack_cli, ['versions', 'diff', f'{a[:7]}..{b[:7]}'])
    assert (r.exit_code, r.output.split('\n')) == (0, [
        f'{a[:7]}..{b[:7]}  beta: moved 02 → 01 · alpha: moved 01 → 02, state draft → posted, target – → #general',
        '',
        '== beta (01-beta.md): unchanged',
        '   renumber: 2 → 1',
        '',
        '== alpha (02-alpha.md): unchanged',
        '   renumber: 1 → 2',
        '   state: draft → posted',
        '   target: None → #general',
        '',
    ])


def test_diff_rejects_an_option_shaped_revision(repo, monkeypatch):
    monkeypatch.chdir(repo.d)
    r = CliRunner().invoke(slack_cli, ['versions', 'diff', '--', '--all'])
    assert (r.exit_code, r.output.splitlines()[-1]) == (2, "Error: Invalid value: not a revision: '--all'")


@pytest.mark.parametrize('args, host', [
    ([], '127.0.0.1'),
    (['-H', '0.0.0.0'], '0.0.0.0'),
])
def test_serve_binds_the_host_given(repo, monkeypatch, args, host):
    """Loopback by default; ``-H`` names another address, e.g. a tailnet IP for a phone on the tailnet."""
    bound = []

    class Server:
        server_address = (host, 3456)

        def serve_forever(self):
            raise KeyboardInterrupt

    def fake_serve(session, name, port, *, host):
        bound.append((name, port, host))
        return Server()

    monkeypatch.chdir(repo.d)
    monkeypatch.setattr('thrds.versions_view.serve', fake_serve)
    r = CliRunner().invoke(slack_cli, ['versions', '-O', '-p', '3456', *args])
    assert (r.exit_code, bound, r.stderr.splitlines()) == (0, [(repo.d.name, 3456, host)], [
        f'Serving {repo.d.name} history at http://{host}:3456/ (ctrl-c to stop)',
        'stopped',
    ])
