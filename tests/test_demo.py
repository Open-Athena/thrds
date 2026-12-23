"""`slck demo` end to end against `FakeWorkspace`, with a second member standing in for the app bot."""
from __future__ import annotations

import tempfile

import pytest
from click.testing import CliRunner

import thrds.slack
from thrds.cli import SLACK_BOT_TOKEN_ENV, SLACK_TOKEN_ENV, cli
from thrds.demo import OP_TEXT, REPLY_EDITED, plan

from tests.fake_workspace import ME, SELF_DM, FakeWorkspace, Member

E2E = 'C0E2E'
BOT = 'U0BOT'
BOT_TOKEN = 'xoxb-bot'

CHECKS = [
    '  ✓ push stages both messages',
    '  ✓ promote only appends',
    '  ✓ re-promote edits only the changed message',
    '  ✓ bystanders are as posted',
    "  ✓ the session's messages follow them",
    '  ✓ pull finds nothing new',
]
PASSED = ['7/7 checks passed', *CHECKS, "  ✓ pull records the bot's reactions"]
PASSED_WITHOUT_BOT = ['6/6 checks passed', *CHECKS]


@pytest.fixture
def ws(tmp_path, monkeypatch) -> FakeWorkspace:
    monkeypatch.chdir(tmp_path)
    for k, v in {'GIT_AUTHOR_NAME': 'T', 'GIT_AUTHOR_EMAIL': 't@example.com', 'GIT_COMMITTER_NAME': 'T', 'GIT_COMMITTER_EMAIL': 't@example.com'}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv(SLACK_TOKEN_ENV, 'xoxp-fake')
    monkeypatch.setenv(SLACK_BOT_TOKEN_ENV, BOT_TOKEN)
    monkeypatch.setattr('time.sleep', lambda s: None)
    monkeypatch.setattr(tempfile, 'tempdir', str(tmp_path))
    the_ws = FakeWorkspace()
    the_ws.names[ME] = 'me'
    the_ws.names[BOT] = 'thrds'
    the_ws.channels[E2E] = {}
    bot = Member(the_ws, BOT, token=BOT_TOKEN, bot_id='B0BOT')

    the_ws.bot = bot

    def factory(*, token, channel):
        client = bot if token == BOT_TOKEN else the_ws
        client.channel = channel
        return client

    monkeypatch.setattr('thrds.cli.SlackClient', factory)
    return the_ws


def _demo(*args: str, code: int = 0):
    result = CliRunner().invoke(cli, ['slack', 'demo', *args], catch_exceptions=False)
    assert result.exit_code == code, result.stderr
    return result


def _tail(result, n: int) -> list[str]:
    return result.stderr.rstrip('\n').split('\n')[-n:]


def _section(result, header: str) -> list[str]:
    """The lines after ``header`` up to the next blank line."""
    lines = result.stderr.split('\n')
    rest = lines[lines.index(header) + 1:]
    return rest[:rest.index('')]


def _sessions(tmp_path) -> list[str]:
    return sorted(p.name for p in tmp_path.glob('slck-demo-*'))


def test_plan_reads_push_and_promote_previews():
    out = 'pushed to staging: channel=D0\n  demo: <new>\n    post [0]\n    post [1]\n  ---\n  SKIP [0] (unchanged)\n  EDIT [1]\n    -a\n    +b\n'
    assert plan(out) == ['POST [0]', 'POST [1]', 'SKIP [0]', 'EDIT [1]']


def test_demo_passes_and_cleans_up(ws, tmp_path):
    result = _demo(E2E)
    assert _tail(result, len(PASSED)) == PASSED
    # Everything it posted is gone: the scratch channel, the staging self-DM, the session dir. What's left is the two
    # DMs `promote` sent you from the bot.
    assert ws.channels[E2E] == {}
    assert ws.channels[SELF_DM] == {}
    assert [m['text'].split(':')[0] for m in ws.channels[ME].values()] == ['Posted *demo* to <#C0E2E>', 'Posted *demo* to <#C0E2E>']
    assert _sessions(tmp_path) == []


def test_demo_without_a_bot_token_posts_only_your_bystanders(ws, tmp_path, monkeypatch):
    monkeypatch.delenv(SLACK_BOT_TOKEN_ENV)
    result = _demo(E2E)
    assert _tail(result, len(PASSED_WITHOUT_BOT)) == PASSED_WITHOUT_BOT
    assert _section(result, '== 1. Bystanders in C0E2E') == ['  (no THRDS_SLACK_BOT_TOKEN: no bystander from someone else, only yours)', '  thread 1001.000100: 2 message(s)']
    assert ws.channels[E2E] == {}
    assert ME not in ws.channels


def test_demo_skips_the_reactions_check_without_the_bots_reactions_scope(ws, tmp_path):
    ws.bot.scopes = {'chat:write'}
    result = _demo(E2E)
    assert _tail(result, len(PASSED_WITHOUT_BOT)) == PASSED_WITHOUT_BOT
    assert _section(result, '== 6. Round trip')[0] == '  (the bot token lacks `reactions:write`: no reactions from someone else for `pull` to record)'
    assert ws.channels[E2E] == {}


def test_demo_keep_leaves_the_thread_and_session(ws, tmp_path):
    _demo('-k', E2E)
    thread = sorted(ws.channels[E2E].values(), key=lambda m: float(m['ts']))
    assert [(m['user'], m['text']) for m in thread[1:]] == [
        (BOT, 'A reply from someone else (the app bot).'),
        (ME, 'A reply of yours, posted outside any session.'),
        (ME, OP_TEXT),
        (ME, REPLY_EDITED),
    ]
    assert thread[0]['user'] == BOT
    assert len(_sessions(tmp_path)) == 1


def test_demo_catches_a_promote_that_converges_the_whole_thread(ws, tmp_path, monkeypatch):
    """The 2026-08-19 incident, reintroduced: without `only_ids`, a promote into a shared thread reconciles every
    message your token posted there, editing and deleting your bystander reply. The demo fails, and keeps it all."""
    real = thrds.slack.SyncOptions
    monkeypatch.setattr('thrds.slack.SyncOptions', lambda **kw: real(**{**kw, 'only_ids': None}))
    result = _demo(E2E, code=1)
    assert _tail(result, 8) == [
        '3/7 checks passed',
        '  ✓ push stages both messages',
        "  ✗ promote only appends: planned ['EDIT [0]', 'POST [1]']",
        '  ✓ re-promote edits only the changed message',
        '  ✗ bystanders are as posted: 1003.000100 edited',
        "  ✗ the session's messages follow them: found [\"The session's second message. Step 4 edited this one.\"]",
        '  ✓ pull finds nothing new',
        "  ✗ pull records the bot's reactions: status shows '[1] 👍 thrds'",
    ]
    assert len(_sessions(tmp_path)) == 1
    assert ws.channels[E2E] != {}
