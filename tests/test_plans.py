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
from tests.test_self_dm_staging import _lines, _run
from thrds import SessionState
from thrds.cli import SLACK_TOKEN_ENV, SLACK_TOKEN_ENV_DEPRECATED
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


@contextmanager
def _serving(d: Path, slack_client):
    session = Session(d)
    httpd = serve(session, 'launch', 0, dist_dir=d / 'no-dist', slack_client=slack_client)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        yield f'http://127.0.0.1:{httpd.server_address[1]}'
    finally:
        httpd.shutdown()
        session.close()


def _get(url: str) -> tuple[int, dict]:
    try:
        with urllib.request.urlopen(url) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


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
    assert caps == (200, {'push': ['staging'], 'promote': ['launch']})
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
    error = {'error': f'no Slack token: plans need {SLACK_TOKEN_ENV} where `slck versions` runs'}
    assert got == [(503, error), (503, error)]
