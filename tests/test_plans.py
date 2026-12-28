"""`thrds.plans` and the viewer's ``/api/plan`` (`specs/viewer-pending-changes.md`, phase 2): the plans `push -n` and
`promote -n` print, as data, computed without writing to Slack or to the session's files.

Runs against `FakeWorkspace` (an in-memory Slack behind a real `SlackClient`), so the CLI's own dry-run paths run.
"""
from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from contextlib import contextmanager
from pathlib import Path

from tests.fake_workspace import SELF_DM
from tests import test_self_dm_staging as dm
from click.testing import CliRunner

from tests.test_self_dm_staging import _lines, _run
from thrds import SessionState
from thrds.cli import SLACK_TOKEN_ENV, SLACK_TOKEN_ENV_DEPRECATED, cli
from thrds.plans import default_client, plan_json
from thrds.versions import Session
from thrds.versions_view import serve

# `test_self_dm_staging`'s fixtures: a `FakeWorkspace`, and a session made from a hand draft in its self-DM.
ws, drafted = dm.ws, dm.drafted

PROD = 'C0PROD'
EDITED = 'Draft OP\n\n+++\n\nReply one, revised\n\n+++\n\nReply two\n\n+++\n\nReply three\n'


def _summary(plan: dict) -> list[str]:
    """A push plan's changes as `push -n` lists them under its thread (`_print_sync_summary`)."""
    return [f"    {a['type']} [{a['index']}]" for t in plan['threads'] for a in t['actions'] if a['type'] != 'skip']


def test_a_push_plan_is_push_n_as_data(drafted, ws):
    root, one, two = drafted
    Path('01-launch.md').write_text(EDITED)
    plan = plan_json(Path.cwd(), 'staging', None, ws)
    assert plan == {
        'kind': 'push', 'remote': 'staging', 'channel': SELF_DM,
        'threads': [{'slug': 'launch', 'file': '01-launch.md', 'ts': root, 'actions': [
            {'type': 'skip', 'index': 0, 'ts': root, 'content': 'Draft OP', 'prior': None},
            {'type': 'edit', 'index': 1, 'ts': one, 'content': 'Reply one, revised', 'prior': 'Reply one'},
            {'type': 'skip', 'index': 2, 'ts': two, 'content': 'Reply two', 'prior': None},
            {'type': 'post', 'index': 3, 'ts': None, 'content': 'Reply three', 'prior': None},
        ]}],
        'deleted': [], 'warnings': [], 'notes': [],
    }
    assert (ws.writes(), Path('01-launch.md').read_text()) == ([], EDITED)
    assert _lines(_run('push', '-n'))[2:] == _summary(plan)


def test_a_push_plan_says_what_it_would_delete_from_a_self_dm(drafted, ws):
    """Staging thrds didn't create: `push` would list the deletions and ask first, so the plan warns with that
    list."""
    root, one, two = drafted
    Path('01-launch.md').write_text('Draft OP\n\n+++\n\nReply one\n')
    plan = plan_json(Path.cwd(), 'staging', None, ws)
    assert (plan['threads'][0]['actions'], plan['warnings']) == (
        # In the order the sync runs them: deletes first.
        [
            {'type': 'delete', 'index': 2, 'ts': two, 'content': None, 'prior': 'Reply two'},
            {'type': 'skip', 'index': 0, 'ts': root, 'content': 'Draft OP', 'prior': None},
            {'type': 'skip', 'index': 1, 'ts': one, 'content': 'Reply one', 'prior': None},
        ],
        [f'push would delete from the staging DM {SELF_DM}:', f'  01-launch.md: {two}  Reply two'],
    )
    assert _lines(_run('push', input='n\n', code=1))[:2] == plan['warnings']


def _posted(ws) -> str:
    """``launch`` promoted to `PROD`, as a new thread: its root's ts."""
    state = SessionState.load(Path.cwd())
    state.prod_channel = PROD
    state.save()
    _run('promote', '-y', 'launch')
    return SessionState.load(Path.cwd()).thread('launch').posted_ts


def test_a_promote_plan_is_promote_n_as_data(drafted, ws):
    root = _posted(ws)
    replies = [m['ts'] for m in sorted(ws.channels[PROD].values(), key=lambda m: m['ts'])]
    Path('01-launch.md').write_text(EDITED)
    ws.calls.clear()
    plan = plan_json(Path.cwd(), 'prod', 'launch', ws)
    warning = "⚠ plan touches 1 existing message(s) (EDIT) — all must be this thread's own prior posts"
    assert plan == {
        'kind': 'promote', 'remote': 'prod', 'channel': PROD,
        'threads': [{'slug': 'launch', 'file': '01-launch.md', 'ts': root, 'actions': [
            {'type': 'skip', 'index': 0, 'ts': replies[0], 'content': 'Draft OP', 'prior': None},
            {'type': 'edit', 'index': 1, 'ts': replies[1], 'content': 'Reply one, revised', 'prior': 'Reply one'},
            {'type': 'skip', 'index': 2, 'ts': replies[2], 'content': 'Reply two', 'prior': None},
            {'type': 'post', 'index': 3, 'ts': None, 'content': 'Reply three', 'prior': None},
        ]}],
        'deleted': [],
        'warnings': [warning],
        'notes': [f'promote launch → new thread in {PROD}', f'note: already posted (ts {root}) — this will sync it in place'],
        'move': None,
    }
    assert ws.writes() == []
    assert _lines(_run('promote', '-n', 'launch')) == [
        f'promote launch → new thread in {PROD}',
        f'  note: already posted (ts {root}) — this will sync it in place',
        '  ---',
        '  SKIP [0] (unchanged)',
        '  EDIT [1]',
        '    -Reply one',
        '    +Reply one, revised',
        '  SKIP [2] (unchanged)',
        '  POST [3]',
        '    +Reply three',
        '  ---',
        f'  {warning}',
        '(dry run — nothing posted)',
    ]


# --- /api/plan ---


def _cli_push(repo: Path, remote: str) -> tuple[int, list[str]]:
    """`run_push` in-process, so it pushes to the test's `FakeWorkspace`: `slck push -y -r REMOTE`'s exit code and
    lines (all on stderr, as `push` prints them)."""
    r = CliRunner().invoke(cli, ['slack', 'push', '-y', '-r', remote], catch_exceptions=False)
    return r.exit_code, _lines(r)


@contextmanager
def _serving(d: Path, slack_client, send: bool | None = None):
    session = Session(d)
    httpd = serve(session, 'launch', 0, dist_dir=d / 'no-dist', slack_client=slack_client, send=send, push_runner=_cli_push)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        yield f'http://127.0.0.1:{httpd.server_address[1]}'
    finally:
        httpd.shutdown()
        session.close()


def _get(url: str) -> tuple[int, dict]:
    return _open(urllib.request.Request(url))


def _open(req: urllib.request.Request) -> tuple[int, dict]:
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def _push(base: str, body: dict, headers: dict | None = None) -> tuple[int, dict]:
    """``POST /api/push`` as the page sends it (JSON, from its own origin), with ``headers`` changed."""
    hs = {'Content-Type': 'application/json', 'Origin': base} | (headers or {})
    return _open(urllib.request.Request(f'{base}/api/push', data=json.dumps(body).encode(), headers=hs, method='POST'))


def test_the_plan_endpoint(drafted, ws):
    """What the page can plan, then a plan stamped with the revision the files are at; a plan the CLI refuses is a
    400."""
    root, one, _ = drafted
    _posted(ws)
    with _serving(Path.cwd(), lambda: ws) as base:
        caps = _get(f'{base}/api/plan')
        clean = _get(f'{base}/api/plan?remote=staging')
        Path('01-launch.md').write_text(EDITED)
        edited = _get(f'{base}/api/plan?remote=staging')
        refused = [_get(f'{base}/api/plan?{q}') for q in ('remote=nope', 'remote=prod', 'remote=staging&slug=launch')]
        raw = _get(f'{base}/api/raw')[1]
    assert caps == (200, {'push': ['staging'], 'promote': ['launch'], 'send': ['staging']})
    assert [(status, p['revision'], p['stamp'], _summary(p)) for status, p in (clean, edited)] == [
        (200, raw['revisions'][1]['sha'], None, []),
        (200, 'WORKTREE', raw['revisions'][0]['stamp'], ['    edit [1]', '    post [3]']),
    ]
    assert refused == [
        (400, {'error': "unknown remote 'nope'; this session has: staging, prod."}),
        (400, {'error': 'a promote plan is per thread: pass its slug'}),
        (400, {'error': 'a push to staging plans every thread: no slug'}),
    ]


def test_no_plans_without_a_slack_token(drafted, monkeypatch):
    for k in (SLACK_TOKEN_ENV, SLACK_TOKEN_ENV_DEPRECATED):
        monkeypatch.delenv(k, raising=False)
    with _serving(Path.cwd(), default_client) as base:
        got = [_get(f'{base}/api/plan{q}') for q in ('', '?remote=staging')]
    error = {'error': f'no Slack token: plans need {SLACK_TOKEN_ENV} where the viewer runs'}
    assert got == [(503, error), (503, error)]


# --- /api/push ---


def test_a_push_from_the_page_sends_the_plan_it_showed(drafted, ws):
    """The page's push runs `slck push` once the plan it showed is still the plan: the same lines `push` prints, the
    self-DM updated, and nothing left to plan."""
    root, one, two = drafted
    Path('01-launch.md').write_text(EDITED)
    with _serving(Path.cwd(), lambda: ws) as base:
        _, shown = _get(f'{base}/api/plan?remote=staging')
        pushed = _push(base, {'remote': 'staging', 'digest': shown['digest']})
        _, after = _get(f'{base}/api/plan?remote=staging')
    assert pushed == (200, {'lines': ['pushed to staging: channel=D0SELF', f'  launch: {root}', '    edit [1]', '    post [3]']})
    assert (ws.texts(SELF_DM, root), _summary(after)) == (['Draft OP', 'Reply one, revised', 'Reply two', 'Reply three'], [])


def test_a_push_of_a_stale_plan_is_refused_with_the_fresh_one(drafted, ws):
    """The files changed after the page read its plan: nothing is sent, and the 409 carries the plan as it is now."""
    root, _, _ = drafted
    Path('01-launch.md').write_text(EDITED)
    with _serving(Path.cwd(), lambda: ws) as base:
        _, shown = _get(f'{base}/api/plan?remote=staging')
        Path('01-launch.md').write_text(DRAFT_OP_ONLY)
        status, body = _push(base, {'remote': 'staging', 'digest': shown['digest']})
    assert (status, body['error'], [(a['type'], a['index']) for t in body['plan']['threads'] for a in t['actions'] if a['type'] != 'skip']) == (
        # In the order the sync runs them: the last reply first.
        409, 'the plan changed since the page showed it: read it again', [('delete', 2), ('delete', 1)],
    )
    assert _sent(ws) == []


DRAFT_OP_ONLY = 'Draft OP\n'


def test_no_push_from_the_page_where_it_may_not(drafted, ws):
    """Refused, with nothing sent: a server that doesn't allow writes; another origin; a non-JSON POST (a form any
    page could submit); staging in a DM that isn't the token owner's own."""
    Path('01-launch.md').write_text(EDITED)
    with _serving(Path.cwd(), lambda: ws, send=False) as base:
        off = (_get(f'{base}/api/plan')[1]['send'], _push(base, {'remote': 'staging', 'digest': 'x'}))
    with _serving(Path.cwd(), lambda: ws) as base:
        digest = _get(f'{base}/api/plan?remote=staging')[1]['digest']
        body = {'remote': 'staging', 'digest': digest}
        foreign = _push(base, body, {'Origin': 'https://example.com'})
        form = _push(base, body, {'Content-Type': 'text/plain'})
        state = SessionState.load(Path.cwd())
        state.staging_channel = 'D0PAT'
        state.save()
        others = (_get(f'{base}/api/plan')[1]['send'], _push(base, body))
    assert [off, foreign, form, others] == [
        ([], (403, {'error': 'writes from the page are off: the server listens on another address than localhost, without `-e`'})),
        (403, {'error': 'a push from another origin (https://example.com)'}),
        (415, {'error': 'a push is a JSON POST'}),
        ([], (403, {'error': "the page pushes only to your self-DM staging, not 'staging'"})),
    ]
    assert _sent(ws) == []


def _sent(ws) -> list[tuple[str, str | None]]:
    """What reached Slack, but `conversations.open`: the self-DM check's lookup, which the fake counts as a write
    (it can create a DM) though for the token owner's own it only finds it."""
    return [w for w in ws.writes() if w[0] != 'conversations.open']
