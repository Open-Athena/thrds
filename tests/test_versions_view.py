"""`slck versions`: the viewer's HTTP API (`thrds.versions_view`) and the `log` / `diff` subcommands."""
from __future__ import annotations

import json
import re
from contextlib import closing, contextmanager
from pathlib import Path
import threading
import urllib.error
import urllib.request

import pytest
from click.testing import CliRunner

from thrds.cli import slack_cli
from thrds.reactions import split as split_reactions
from thrds.richblocks import block
from thrds.slack import SlackClient
from thrds.versions import Session, engine, raw_json
from thrds.versions_view import serve
from tests.test_versions import ALPHA, ALPHA_V2, Repo, _threads, build_demo, build_dirty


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


@contextmanager
def _serving(d: Path):
    """The viewer's server over the session in ``d`` (stub bundle), as its base URL."""
    session = Session(d)
    httpd = serve(session, 'demo', 0, dist_dir=d / 'no-dist')
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        yield f'http://127.0.0.1:{httpd.server_address[1]}'
    finally:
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


def _msg(md: str, wire: str | None = None, ids: list[str] | None = None) -> dict:
    payload = {'text': wire or md, 'unfurl_links': False, 'unfurl_media': False}
    return {'md': md, 'sender': None, 'icon': None, 'ids': ids or [], 'reactions': [], 'payload': payload}


def _messages(r: Repo, sha: str) -> dict:
    """The engine's ``messages`` at ``sha``: what the viewer's `slack`, `source` and `blocks` views draw."""
    with closing(Session(r.d)) as s:
        return json.loads(engine(raw_json(s, r.d.name), 'messages', sha))


def test_messages_carry_markdown_and_the_slack_payload(repo):
    """Each message as stored, and as `post` would send it; `me` is the session repo's git user."""
    assert _messages(repo, repo.shas[4]) == {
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
    }


def test_messages_name_the_emoji_a_payload_uses(tmp_path):
    """A list goes out as `rich_text`; its standard emoji get characters, and a custom one keeps its file."""
    r = Repo(tmp_path)
    md = 'Plan :tada:\n- one ![:custom:](emoji-custom.png)'
    sha = r.commit('thrds: init', {'thrds.yml': _threads({'plan': {'state': 'draft'}}), '01-plan.md': f'{md}\n'})
    body = _messages(r, sha)
    payload = {'text': 'Plan :tada:\n- one :custom:', 'unfurl_links': False, 'unfurl_media': False, 'blocks': [block(md)]}
    assert (body['emoji'], body['unicode'], body['threads'][0]['messages']) == (
        {'custom': 'emoji-custom.png'}, {'tada': '🎉'}, [{'md': md, 'sender': None, 'icon': None, 'ids': [], 'reactions': [], 'payload': payload}],
    )


def test_a_reactions_line_is_listed_not_sent(tmp_path):
    """The `slack` view draws a message's reactions line as reactions: the payload leaves it out, as `push` does."""
    r = Repo(tmp_path)
    md = 'Pick one\n\n<!-- reactions: one +1 custom -->'
    sha = r.commit('thrds: init', {'thrds.yml': _threads({'poll': {'state': 'draft'}}), '01-poll.md': f'{md}\n'})
    body = _messages(r, sha)
    assert (body['unicode'], body['threads'][0]['messages']) == (
        {'+1': '👍', 'one': '1️⃣'},
        [{'md': md, 'sender': None, 'icon': None, 'ids': [], 'reactions': ['one', '+1', 'custom'], 'payload': {'text': 'Pick one', 'unfurl_links': False, 'unfurl_media': False}}],
    )


# Every shape `push` turns into Block Kit or mrkdwn, so the check below covers each path through `message_payload`.
SHAPES = [
    'Plain text with **bold**, _italic_, ~~struck~~, `code` and a [link](https://example.com/a).',
    '# A heading\n\nA paragraph after it.\n\n> a quote\n> on two lines',
    '- one\n- two\n    - nested under two\n        - deeper\n- three',
    '1. first\n2. second\n    - a bullet under second\n3. third',
    'Before the table:\n\n| name | n |\n|:---|---:|\n| x | 1 |\n| **y** | 2 |\n\nAfter it.',
    'Some code:\n\n```py\nx = 1\nprint(x)\n```',
    'Shipped :tada: :+1: and a custom ![:custom:](emoji-custom.png) one',
    'Hi <@U0000001> in <#C0000001>, cc <!subteam^S0000001> <!here>',
    'With a chart:\n\n![chart](https://img.example/c.png)',
    'Pick one\n\n<!-- reactions: one +1 -->',
    '---\n\nAfter a rule.',
]


def test_the_viewer_draws_the_payload_push_sends(tmp_path):
    """The viewer's Slack payloads come from the TS engine's port of `message_payload`; `push` sends the Python one.
    They must agree, message by message, or the `slack` view shows something other than what readers will get."""
    r = Repo(tmp_path)
    sha = r.commit('thrds: init', {
        'thrds.yml': _threads({'shapes': {'state': 'draft'}}),
        '01-shapes.md': '\n\n+++\n\n'.join(SHAPES) + '\n',
    })
    client = SlackClient(token='', channel='')
    [thread] = _messages(r, sha)['threads']
    assert [m['payload'] for m in thread['messages']] == [client.message_payload(split_reactions(md)[0]) for md in SHAPES]


def test_blob(repo, server):
    status, ctype, cache, body = _get(f'{server}/api/blob/{repo.shas[2]}/00-preamble.md')
    assert (status, ctype, cache, body) == (200, 'text/markdown', 'public, max-age=31536000, immutable', b'Intro line.\n')


def test_raw_is_the_history_the_page_computes_from_and_polls_as_304s(repo, server):
    status, _, cache, body = _get(f'{server}/api/raw')
    raw = json.loads(body)
    shas = repo.shas
    assert (status, cache, sorted(raw), raw['session']) == (
        200, 'no-cache', ['blobs', 'docHint', 'me', 'remotes', 'revisions', 'session', 'trees'], 'demo',
    )
    # The staging snapshot is in the history here (`build_demo` points the ref at a commit), so it adds no tree.
    assert raw['remotes'] == {'staging': {'sha': shas[2], 'time': raw['revisions'][3]['time']}}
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


def _poll(base: str, etag: str | None = None) -> tuple[int, str, str | None]:
    """A poll of ``/api/raw`` as the page makes it: ``(status, ETag, first revision's sha)``, the sha ``None`` on a
    304."""
    req = urllib.request.Request(f'{base}/api/raw', headers={'If-None-Match': etag} if etag else {})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, r.headers['ETag'], json.loads(r.read())['revisions'][0]['sha']
    except urllib.error.HTTPError as e:
        return e.code, e.headers['ETag'], None


def test_raw_polls_pick_up_an_edit_and_its_revert(tmp_path):
    """An edit to a thread file changes the ETag, so the page's next poll gets the `WORKTREE` revision; reverting the
    edit restores the clean ETag."""
    r = Repo(tmp_path)
    head = r.commit('thrds: init', {'thrds.yml': _threads({'alpha': {'state': 'draft'}}), '01-alpha.md': ALPHA})
    with _serving(r.d) as base:
        clean = _poll(base)
        unchanged = _poll(base, clean[1])
        (r.d / '01-alpha.md').write_text(ALPHA_V2)
        edited = _poll(base, clean[1])
        edited_again = _poll(base, edited[1])
        (r.d / '01-alpha.md').write_text(ALPHA)
        reverted = _poll(base, edited[1])
    assert [(status, sha) for status, _, sha in (clean, unchanged, edited, edited_again, reverted)] == [
        (200, head), (304, None), (200, 'WORKTREE'), (304, None), (200, head),
    ]
    assert (edited[1] == clean[1], reverted[1] == clean[1]) == (False, True)


def test_blob_at_the_working_tree_is_the_file_on_disk(tmp_path):
    """Session files and tracked ones, never cached; nothing else in the directory."""
    r, _ = build_dirty(tmp_path)
    with _serving(r.d) as base:
        got = {name: _get(f'{base}/api/blob/WORKTREE/{name}') for name in ('01-alpha.md', '03-gamma.md', 'notes.md')}
        refused = {name: _json(f'{base}/api/blob/WORKTREE/{name}') for name in ('scratch.txt', '02-beta.md')}
    assert got == {
        '01-alpha.md': (200, 'text/markdown', 'no-store', ALPHA_V2.encode()),
        '03-gamma.md': (200, 'text/markdown', 'no-store', b'Gamma OP.\n'),
        'notes.md': (200, 'text/markdown', 'no-store', b'Tracked notes.\n'),
    }
    assert refused == {
        'scratch.txt': (404, {'error': 'no scratch.txt in the working tree'}),
        '02-beta.md': (404, {'error': 'no 02-beta.md in the working tree'}),
    }


def test_raw_sends_a_binary_blob_byte_for_byte(tmp_path):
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
    ('/api/blob/--output=x/00-preamble.md', 404, "not a revision: '--output=x'"),
    ('/api/blob/deadbeef/00-preamble.md', 404, None),
    ('/api/blob/HEAD/..%2Fx', 400, "bad request: not a session file: '../x'"),
    ('/api/diff?b=HEAD', 404, 'no endpoint /api/diff'),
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


def test_diff_json(repo, monkeypatch):
    monkeypatch.chdir(repo.d)
    r = CliRunner().invoke(slack_cli, ['versions', 'diff', '-j', repo.shas[2][:7]])
    d = json.loads(r.output)
    assert (r.exit_code, d['a'], d['b'], d['summary'], [(t['slug'], t['op']) for t in d['threads']]) == (
        0, repo.shas[1], repo.shas[2], 'alpha: 2 messages edited · beta: +1 message',
        [('preamble', 'same'), ('alpha', 'edit'), ('beta', 'edit')],
    )


def test_diff_rejects_an_option_shaped_revision(repo, monkeypatch):
    monkeypatch.chdir(repo.d)
    r = CliRunner().invoke(slack_cli, ['versions', 'diff', '--', '--all'])
    assert (r.exit_code, r.output.splitlines()[-1]) == (2, "Error: Invalid value: not a revision: '--all'")


@pytest.mark.parametrize('args, host, send', [
    ([], '127.0.0.1', None),
    (['-H', '0.0.0.0'], '0.0.0.0', None),
    (['-e', '-H', '0.0.0.0'], '0.0.0.0', True),
])
def test_serve_binds_the_host_given(repo, monkeypatch, args, host, send):
    """Loopback by default; ``-H`` names another address, e.g. a tailnet IP for a phone on the tailnet. Whether the
    page may push is `serve`'s call by host (``None``: only on loopback), unless ``-e`` allows it anywhere."""
    bound = []

    class Server:
        server_address = (host, 3456)

        def serve_forever(self):
            raise KeyboardInterrupt

    def fake_serve(session, name, port, *, host, send):
        bound.append((name, port, host, send))
        return Server()

    monkeypatch.chdir(repo.d)
    monkeypatch.setattr('thrds.versions_view.serve', fake_serve)
    r = CliRunner().invoke(slack_cli, ['versions', '-O', '-p', '3456', *args])
    assert (r.exit_code, bound, r.stderr.splitlines()) == (0, [(repo.d.name, 3456, host, send)], [
        f'Serving {repo.d.name} history at http://{host}:3456/ (ctrl-c to stop)',
        'stopped',
    ])
