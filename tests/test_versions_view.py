"""`slck versions`: the viewer's HTTP API (`thrds.versions_view`) and the `log` / `diff` subcommands."""
from __future__ import annotations

import json
import re
from contextlib import closing
import threading
import urllib.error
import urllib.request

import pytest
from click.testing import CliRunner

from thrds.cli import slack_cli
from thrds.versions import Session
from thrds.richblocks import block
from thrds.versions_view import messages_json, serve
from tests.test_versions import Repo, _threads, build_demo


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


def _msg(md: str, wire: str | None = None, ids: list[str] | None = None) -> dict:
    payload = {'text': wire or md, 'unfurl_links': False, 'unfurl_media': False}
    return {'md': md, 'sender': None, 'icon': None, 'ids': ids or [], 'reactions': [], 'payload': payload}


def test_messages_carry_markdown_and_the_slack_payload(repo, server):
    """Each message as stored, and as `post` would send it; `me` is the session repo's git user."""
    status, body = _json(f'{server}/api/messages/{repo.shas[4]}')
    assert (status, body) == (200, {
        'sha': repo.shas[4], 'platform': 'slack', 'me': 'Test', 'emoji': {}, 'unicode': {},
        'threads': [
            {'slug': 'preamble', 'file': '00-preamble.md', 'state': 'draft', 'target': None, 'messages': [
                _msg('Intro line.'),
            ]},
            {'slug': 'beta', 'file': '01-beta.md', 'state': 'draft', 'target': None, 'messages': [
                _msg('Beta OP.'),
                _msg('Beta reply.'),
            ]},
            {'slug': 'alpha', 'file': '02-alpha.md', 'state': 'posted', 'target': '#general', 'messages': [
                _msg('Alpha OP with a [link](https://a.example/two).', 'Alpha OP with a <https://a.example/two|link>.', ['prod:1.1']),
                _msg('Alpha reply one, revised.', ids=['prod:1.2']),
            ]},
        ],
    })


def test_messages_name_the_emoji_a_payload_uses(tmp_path):
    """A list goes out as `rich_text`; its standard emoji get characters, and a custom one keeps its file."""
    r = Repo(tmp_path)
    md = 'Plan :tada:\n- one ![:custom:](emoji-custom.png)'
    sha = r.commit('thrds: init', {'thrds.yml': _threads({'plan': {'state': 'draft'}}), '01-plan.md': f'{md}\n'})
    with closing(Session(r.d)) as session:
        body = messages_json(session, sha)
    payload = {'text': 'Plan :tada:\n- one :custom:', 'unfurl_links': False, 'unfurl_media': False, 'blocks': [block(md)]}
    assert (body['emoji'], body['unicode'], body['threads'][0]['messages']) == (
        {'custom': 'emoji-custom.png'}, {'tada': '🎉'}, [{'md': md, 'sender': None, 'icon': None, 'ids': [], 'reactions': [], 'payload': payload}],
    )


def test_a_reactions_line_is_listed_not_sent(tmp_path):
    """The `slack` view draws a message's reactions line as reactions: the payload leaves it out, as `push` does."""
    r = Repo(tmp_path)
    md = 'Pick one\n\n<!-- reactions: one +1 custom -->'
    sha = r.commit('thrds: init', {'thrds.yml': _threads({'poll': {'state': 'draft'}}), '01-poll.md': f'{md}\n'})
    with closing(Session(r.d)) as session:
        body = messages_json(session, sha)
    assert (body['unicode'], body['threads'][0]['messages']) == (
        {'+1': '👍', 'one': '1️⃣'},
        [{'md': md, 'sender': None, 'icon': None, 'ids': [], 'reactions': ['one', '+1', 'custom'], 'payload': {'text': 'Pick one', 'unfurl_links': False, 'unfurl_media': False}}],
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


def test_raw_is_the_history_the_page_computes_from_and_polls_as_304s(repo, server):
    status, _, cache, body = _get(f'{server}/api/raw')
    raw = json.loads(body)
    shas = repo.shas
    assert (status, cache, sorted(raw), raw['session']) == (
        200, 'no-cache', ['blobs', 'docHint', 'me', 'revisions', 'session', 'trees'], 'demo',
    )
    assert [(r['sha'], r['parent'], r['message'], r['refs']) for r in raw['revisions']] == [
        (shas[5], shas[4], 'rename alpha', ['HEAD']),
        (shas[4], shas[3], 'thrds: promote alpha', []),
        (shas[3], shas[2], 'thrds: reorder', []),
        (shas[2], shas[1], 'v2: edit alpha, reply in beta', ['upstream', 'staging']),
        (shas[1], shas[0], 'thrds: migrate demo.md → per-thread files', []),
        (shas[0], None, 'thrds: init demo', []),
    ]
    assert sorted(raw['trees']) == sorted(shas)
    tree = raw['trees'][shas[2]]
    assert (sorted(tree), raw['blobs'][tree['00-preamble.md']]) == (
        ['00-preamble.md', '01-alpha.md', '02-beta.md', 'thrds.yml'], 'Intro line.\n',
    )
    assert sorted(raw['blobs']) == sorted({oid for t in raw['trees'].values() for oid in t.values()})

    with urllib.request.urlopen(f'{server}/api/raw') as r:
        etag = r.headers['ETag']
    req = urllib.request.Request(f'{server}/api/raw', headers={'If-None-Match': etag})
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(req)
    assert (e.value.code, e.value.headers['ETag'], e.value.read()) == (304, etag, b'')


def test_raw_sends_a_binary_blob_byte_for_byte(tmp_path):
    from thrds.versions_view import raw_json
    from tests.test_versions import _git
    r = Repo(tmp_path)
    png = bytes(range(256))
    (tmp_path / 'img.png').write_bytes(png)
    _git(tmp_path, 'add', 'img.png')
    r.commit('add an image', {})
    with closing(Session(r.d)) as session:
        raw = raw_json(session, 's')
    [tree] = raw['trees'].values()
    assert raw['blobs'][tree['img.png']].encode('latin-1') == png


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
