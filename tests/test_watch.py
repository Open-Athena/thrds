"""`slck watch` and the ready-state controls it reads (`specs/done/reactions.md` §3): 🟢 / 🔴 on a staged OP, `@thrds`
command replies, `slck retarget`, and how `pull` and `push` keep the controls out of the draft.

Parsing is tested on raw Slack messages; the verbs run end to end against `FakeWorkspace` (a real `SlackClient` over
an in-memory Slack), with the session staged in the self-DM.
"""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from click.testing import CliRunner

from tests.fake_workspace import ME, SELF_DM, FakeWorkspace
from thrds import SessionState, ThreadEntry, ThreadTarget
from thrds.cli import SLACK_BOT_TOKEN_ENV, SLACK_TOKEN_ENV, _parse_destination, cli
from thrds.slack import SlackApiError
from thrds.state import RemotePointer
from thrds.watch import Command, Mark, events, is_command, parse_command, ready_mark, transient
from thrds.watch_cli import run

BOT = 'U0BOT'
BOT_TOKEN = 'xoxb-bot'
PROD = 'C0PROD'
OP_TS = '1700000000.000100'


# --- parsing ---


@pytest.mark.parametrize('text, expected', [
    (f'<@{BOT}> push', ('push', ())),
    (f'  <@{BOT}|thrds>  Retarget <#C0NEW|eng>', ('retarget', ('<#C0NEW|eng>',))),
    (f'<@{BOT}> retarget <https://ex.slack.com/archives/C0NEW>\nplease', ('retarget', ('<https://ex.slack.com/archives/C0NEW>', 'please'))),
    (f'<@{BOT}>', ('', ())),
    (f'hey <@{BOT}> push', None),
    ('<@U0PAT> push', None),
])
def test_parse_command(text, expected):
    assert parse_command(text, BOT) == expected


def _reply(text: str, ts: str = '1700000000.000200', **kw) -> dict:
    return {'ts': ts, 'thread_ts': OP_TS, 'user': ME, 'text': text, **kw}


@pytest.mark.parametrize('raw, bot, expected', [
    (_reply(f'<@{BOT}> push'), BOT, True),
    (_reply(f'<@{BOT}> push'), None, False),
    (_reply('push'), BOT, False),
    ({'ts': OP_TS, 'user': ME, 'text': f'<@{BOT}> push'}, BOT, False),
    ({'ts': OP_TS, 'thread_ts': OP_TS, 'user': ME, 'text': f'<@{BOT}> push'}, BOT, False),
    (_reply(f'<@{BOT}> push', metadata={'event_type': 'thrds', 'event_payload': {}}), BOT, False),
], ids=['reply', 'no-bot-user', 'no-mention', 'top-level', 'op', 'sent-by-thrds'])
def test_is_command(raw, bot, expected):
    assert is_command(raw, bot) == expected


@pytest.mark.parametrize('reactions, expected', [
    (None, (None, ())),
    ([{'name': 'eyes', 'users': ['U0PAT']}], (None, ())),
    ([{'name': 'large_green_circle', 'users': [ME, 'U0PAT']}], ('ready', (ME, 'U0PAT'))),
    ([{'name': 'green_circle', 'users': [ME]}], ('ready', (ME,))),
    ([{'name': 'large_green_circle', 'users': [ME]}, {'name': 'red_circle', 'users': ['U0PAT']}], ('draft', ('U0PAT',))),
])
def test_ready_mark(reactions, expected):
    assert ready_mark(reactions) == expected


def _thread(op_reactions: list[dict] | None = None) -> list[dict]:
    return [
        {'ts': OP_TS, 'thread_ts': OP_TS, 'user': ME, 'text': 'OP', 'reactions': op_reactions or []},
        _reply(f'<@{BOT}> push', ts='1700000000.000200'),
        _reply('a reply to the draft', ts='1700000000.000300'),
        _reply(f'<@{BOT}> retarget <#C0NEW>', ts='1700000000.000400', user='U0PAT'),
        _reply(f'<@{BOT}> archive', ts='1700000000.000500', metadata={'event_type': 'thrds'}),
        _reply(f'<@{BOT}>', ts='1700000000.000600'),
    ]


def test_events_are_new_commands_then_a_changed_mark():
    raw = _thread([{'name': 'large_green_circle', 'users': ['U0PAT']}])
    assert events(raw, RemotePointer(ts=OP_TS, watched='1700000000.000200'), BOT, terminal=False) == [
        Command(ts='1700000000.000400', user='U0PAT', verb='retarget', args=('<#C0NEW>',)),
        Command(ts='1700000000.000600', user=ME, verb=''),
        Mark(mark='ready', users=('U0PAT',)),
    ]


@pytest.mark.parametrize('pointer, terminal, op_reactions, expected', [
    (RemotePointer(ts=OP_TS, watched='1700000000.000600', mark='ready'), False, [{'name': 'large_green_circle', 'users': [ME]}], []),
    (RemotePointer(ts=OP_TS, watched='1700000000.000600', mark='ready'), False, [], [Mark(mark=None)]),
    (RemotePointer(ts=OP_TS, watched='1700000000.000600'), True, [{'name': 'large_green_circle', 'users': [ME]}], []),
], ids=['mark-unchanged', 'mark-removed', 'terminal-thread'])
def test_events_after_everything_was_handled(pointer, terminal, op_reactions, expected):
    assert events(_thread(op_reactions), pointer, BOT, terminal=terminal) == expected


def test_events_without_a_bot_user_are_marks_only():
    assert events(_thread(), RemotePointer(ts=OP_TS, mark='draft'), None, terminal=False) == [Mark(mark=None)]


@pytest.mark.parametrize('code, expected', [
    ('http_429', True), ('ratelimited', True), ('http_503', True), ('timeout', True), ('transport_error', True),
    ('invalid_auth', False), ('channel_not_found', False), ('http_403', False),
])
def test_transient(code, expected):
    assert transient(code) == expected


class Stub:
    """A client that resolves channel names, for `_parse_destination`."""
    def list_channels_by_name(self) -> dict[str, str]:
        return {'new': 'C0NEW'}


@pytest.mark.parametrize('ref, expected', [
    ('<#C0NEW|new>', ThreadTarget(channel='C0NEW')),
    ('<#C0NEW>', ThreadTarget(channel='C0NEW')),
    ('C0NEW', ThreadTarget(channel='C0NEW')),
    ('#new', ThreadTarget(channel='C0NEW')),
    ('<https://ex.slack.com/archives/C0NEW>', ThreadTarget(channel='C0NEW')),
    ('<https://ex.slack.com/archives/C0NEW/p1700000000000100>', ThreadTarget(channel='C0NEW', thread_ts='1700000000.000100')),
    ('https://ex.slack.com/archives/C0NEW/p1700000000000200?thread_ts=1700000000.000100&cid=C0NEW', ThreadTarget(channel='C0NEW', thread_ts='1700000000.000100')),
])
def test_parse_destination(ref, expected):
    assert _parse_destination(Stub(), ref) == expected


# --- the poll loop ---


def _poll(*outcomes):
    """A poll that raises or returns each of ``outcomes`` in turn."""
    it = iter(outcomes)

    def poll() -> bool:
        o = next(it)
        if isinstance(o, Exception):
            raise o
        return o
    return poll


def _limited(code: str = 'http_429') -> SlackApiError:
    return SlackApiError('conversations.replies', code)


def test_run_backs_off_while_rate_limited_and_resets_after_a_clean_poll(capsys):
    slept: list[float] = []
    run(_poll(_limited(), _limited('http_503'), True, _limited(), False), 20.0, sleep=slept.append)
    assert slept == [40.0, 80.0, 20.0, 40.0]
    assert capsys.readouterr().err.splitlines() == [
        'watch: http_429; polling again in 40s',
        'watch: http_503; polling again in 80s',
        'watch: http_429; polling again in 40s',
    ]


def test_run_backoff_is_capped():
    slept: list[float] = []
    run(_poll(_limited(), _limited(), _limited(), False), 300.0, sleep=slept.append)
    assert slept == [600.0, 600.0, 600.0]


@pytest.mark.parametrize('once, code', [(False, 'invalid_auth'), (True, 'http_429')])
def test_run_stops_on_a_failure_it_cant_wait_out(once, code):
    slept: list[float] = []
    with pytest.raises(SlackApiError) as e:
        run(_poll(_limited(code)), 20.0, once=once, sleep=slept.append)
    assert (e.value.code, slept) == (code, [])


# --- end to end ---


class Bot:
    """The app's bot token: who `auth.test` says it is, and the DMs `promote` sends through it."""
    bot_ids = (BOT, 'B0BOT')

    def __init__(self):
        self.posts: list[str] = []

    def post(self, content: str, **kw) -> None:
        self.posts.append(content)


def _git(*args: str) -> str:
    return subprocess.run(['git', *args], check=True, capture_output=True, text=True).stdout.strip()


def _run(*args: str, input: str | None = None, code: int = 0):
    result = CliRunner().invoke(cli, ['slack', *args], input=input, catch_exceptions=False)
    assert result.exit_code == code, result.stderr
    return result


def _lines(result) -> list[str]:
    return result.stderr.rstrip('\n').split('\n')


@pytest.fixture
def ws(tmp_path, monkeypatch) -> FakeWorkspace:
    monkeypatch.chdir(tmp_path)
    for k, v in {'GIT_AUTHOR_NAME': 'T', 'GIT_AUTHOR_EMAIL': 't@example.com', 'GIT_COMMITTER_NAME': 'T', 'GIT_COMMITTER_EMAIL': 't@example.com'}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv(SLACK_TOKEN_ENV, 'xoxp-fake')
    monkeypatch.setenv(SLACK_BOT_TOKEN_ENV, BOT_TOKEN)
    monkeypatch.setattr('time.sleep', lambda s: None)
    the_ws = FakeWorkspace()
    the_ws.names[ME] = 'me'
    bot = Bot()

    def factory(*, token, channel):
        if token == BOT_TOKEN:
            return bot
        the_ws.channel = channel
        return the_ws

    monkeypatch.setattr('thrds.cli.SlackClient', factory)
    return the_ws


DRAFT_FILE = 'Draft OP\n\n+++\n\nReply one\n'


@pytest.fixture
def root(ws, tmp_path, monkeypatch) -> str:
    """A session made from a hand draft in the self-DM (an OP and a reply), aimed at `PROD` by default, with the shell
    in its dir. Returns the draft's root ts."""
    ts = ws.add(SELF_DM, 'Draft OP')
    ws.add(SELF_DM, 'Reply one', thread_ts=ts)
    _run('init', '-G', '-f', f"https://ex.slack.com/archives/{SELF_DM}/p{ts.replace('.', '')}", 'launch')
    monkeypatch.chdir(tmp_path / 'slck' / 'launch')
    state = SessionState.load()
    state.prod_channel = PROD
    state.save()
    _git('commit', '-qam', 'aim at prod')
    ws.calls.clear()
    return ts


STARTUP = [
    f'watching the staging DM {SELF_DM} (once): 🟢 on an OP arms its promote, 🔴 marks it a draft',
    f'  commands: reply <@{BOT}> `push`, `retarget <#channel or link>` or `archive`',
]


def _staging(slug: str = 'launch') -> RemotePointer:
    return SessionState.load().threads[slug].remotes['staging']


def test_green_arms_the_promote_and_a_yes_posts_it(root, ws):
    ws.react(SELF_DM, root, 'large_green_circle')
    result = _run('watch', '-o', input='y\n')
    entry = SessionState.load().threads['launch']
    assert _lines(result) == STARTUP + [
        '01-launch.md: 🟢 from me: draft → ready',
        f'promote launch → new thread in {PROD}',
        '  ---',
        '  POST [0]',
        '    +Draft OP',
        '  POST [1]',
        '    +Reply one',
        '  ---',
        'Apply this plan? [y/N]: y',
        f'posted launch: {entry.posted_ts}',
        f'  DM sent to {ME}',
    ]
    assert ws.texts(PROD, entry.posted_ts) == ['Draft OP', 'Reply one']
    assert (entry.state, entry.remotes['staging'].mark) == ('posted', 'ready')
    assert _git('log', '-3', '--format=%s').split('\n') == [
        'thrds: watch launch: 🟢',
        f'thrds: promote launch → {PROD}',
        f'thrds: watch: the app bot user is {BOT}',
    ]


def test_a_declined_promote_isnt_asked_again_after_a_restart(root, ws):
    ws.react(SELF_DM, root, 'large_green_circle')
    first = _run('watch', '-o', input='n\n')
    again = _run('watch', '-o')
    assert _lines(first)[-2:] == ['Apply this plan? [y/N]: n', '  declined']
    assert _lines(again) == STARTUP
    assert ws.writes() == []
    assert (SessionState.load().threads['launch'].state, _staging().mark) == ('ready', 'ready')


def test_red_marks_the_thread_a_draft_and_wins_over_green(root, ws):
    state = SessionState.load()
    state.threads['launch'].state = 'ready'
    state.save()
    ws.react(SELF_DM, root, 'large_green_circle')
    ws.react(SELF_DM, root, 'red_circle', user='U0PAT')
    result = _run('watch', '-o')
    assert _lines(result) == STARTUP + ['01-launch.md: 🔴 from pat: ready → draft']
    assert (SessionState.load().threads['launch'].state, _staging().mark) == ('draft', 'draft')


def test_push_command_promotes_once(root, ws):
    cmd = ws.add(SELF_DM, f'<@{BOT}> push', thread_ts=root)
    result = _run('watch', '-o', input='y\n')
    again = _run('watch', '-o')
    entry = SessionState.load().threads['launch']
    assert _lines(result)[2] == '01-launch.md: `push` from me'
    assert _lines(result)[-3:] == ['Apply this plan? [y/N]: y', f'posted launch: {entry.posted_ts}', f'  DM sent to {ME}']
    assert _lines(again) == STARTUP
    assert (entry.state, entry.remotes['staging'].watched) == ('posted', cmd)


def test_push_command_is_refused_while_the_op_is_red(root, ws):
    ws.react(SELF_DM, root, 'red_circle')
    ws.add(SELF_DM, f'<@{BOT}> push', thread_ts=root)
    result = _run('watch', '-o')
    assert _lines(result) == STARTUP + [
        '01-launch.md: `push` from me',
        '  not done: its OP is marked 🔴 (not ready); remove that first',
        '01-launch.md: 🔴 from me: draft',
    ]
    assert ws.writes() == []


def test_push_command_is_refused_while_the_file_differs_from_staging(root, ws):
    Path('01-launch.md').write_text('Draft OP, edited here\n\n+++\n\nReply one\n')
    ws.add(SELF_DM, f'<@{BOT}> push', thread_ts=root)
    result = _run('watch', '-o')
    assert _lines(result) == STARTUP + [
        '01-launch.md: `push` from me',
        '  not done: 01-launch.md differs from its staged copy; `slck pull` (edited in Slack) or `slck push` '
        '(edited here) first, so what gets posted is what was reviewed',
    ]
    assert ws.writes() == []


def test_retarget_command_aims_the_thread_and_pull_keeps_it(root, ws):
    cmd = ws.add(SELF_DM, f'<@{BOT}> retarget <#C0NEW|new>', thread_ts=root)
    result = _run('watch', '-o')
    assert _lines(result) == STARTUP + [
        '01-launch.md: `retarget <#C0NEW|new>` from me',
        f'retargeted launch → C0NEW (was {PROD})',
        '  updated the chrome line on its staged OP',
    ]
    assert ws.texts(SELF_DM, root) == ['Draft OP\n\n→ <#C0NEW>', 'Reply one', f'<@{BOT}> retarget <#C0NEW|new>']
    _run('pull')
    assert (Path('01-launch.md').read_text(), SessionState.load().target_for('launch'), _staging().watched) == (
        DRAFT_FILE, ThreadTarget(channel='C0NEW'), cmd,
    )


def test_unknown_command_is_reported_once(root, ws):
    ws.add(SELF_DM, f'<@{BOT}> ship it', thread_ts=root)
    result = _run('watch', '-o')
    again = _run('watch', '-o')
    assert _lines(result) == STARTUP + [
        '01-launch.md: `ship it` from me',
        '  not a command; try `push`, `retarget <#channel or link>` or `archive`',
    ]
    assert _lines(again) == STARTUP


def test_archive_command_waits_for_every_thread_to_be_done(root, ws):
    ws.add(SELF_DM, f'<@{BOT}> archive', thread_ts=root)
    result = _run('watch', '-o')
    assert _lines(result) == STARTUP + [
        '01-launch.md: `archive` from me',
        '  not done: 1 thread(s) still pending: launch. Promote or drop them first, or pass -f to archive anyway.',
    ]
    assert ws.writes() == []


def test_archive_command_asks_then_archives_a_staging_pc_and_ends_the_watch(ws):
    op = ws.add('C0STAGE', 'Alpha OP')
    ws.add('C0STAGE', f'<@{BOT}> archive', thread_ts=op)
    Path('01-alpha.md').write_text('Alpha OP\n')
    SessionState.new(session_slug='s', staging_channel='C0STAGE', threads={
        'alpha': ThreadEntry(state='posted', remotes={'staging': RemotePointer(ts=op)}),
    }).save()
    result = _run('watch', input='y\n')
    assert _lines(result) == [
        'watching the staging PC C0STAGE (every 20s; Ctrl-C stops): 🟢 on an OP arms its promote, 🔴 marks it a draft',
        f'  commands: reply <@{BOT}> `push`, `retarget <#channel or link>` or `archive`',
        '01-alpha.md: `archive` from me',
        'Archive the staging PC C0STAGE? [y/N]: y',
        'archived staging PC: C0STAGE',
    ]
    assert (ws.archived, SessionState.load().staging_archived) == ({'C0STAGE'}, True)


def test_pull_and_push_leave_commands_out_of_the_draft(root, ws):
    _run('watch', '-o')
    reply = ws._thread(SELF_DM, root)[1]['ts']
    ws.add(SELF_DM, f'<@{BOT}> ship it', thread_ts=root)
    _run('pull')
    pulled = Path('01-launch.md').read_text()
    Path('01-launch.md').write_text('Draft OP\n\n+++\n\nReply one, revised\n')
    ws.calls.clear()
    _run('push')
    assert pulled == DRAFT_FILE
    # The OP's edit is its first chrome line (the session's prod channel is its target).
    assert ws.writes() == [('chat.update', reply), ('chat.update', root)]
    assert ws.texts(SELF_DM, root) == [f'Draft OP\n\n→ <#{PROD}>', 'Reply one, revised', f'<@{BOT}> ship it']


def test_a_ready_mark_on_the_op_is_not_one_of_the_drafts_reactions(root, ws):
    """`pull` doesn't write your 🟢 into the OP's reactions line (a promote would add it to the posted message), and
    `push` doesn't remove it while converging that line."""
    ws.react(SELF_DM, root, 'large_green_circle')
    ws.react(SELF_DM, root, 'eyes')
    _run('pull')
    pulled = Path('01-launch.md').read_text()
    Path('01-launch.md').write_text('Draft OP\n\n<!-- reactions: one -->\n\n+++\n\nReply one\n')
    _run('push')
    assert pulled == 'Draft OP\n\n<!-- reactions: eyes -->\n\n+++\n\nReply one\n'
    assert [(r['name'], r['users']) for r in ws.channels[SELF_DM][root]['reactions']] == [
        ('large_green_circle', [ME]),
        ('one', [ME]),
    ]


def test_without_a_bot_token_commands_are_off(root, ws, monkeypatch):
    monkeypatch.delenv(SLACK_BOT_TOKEN_ENV)
    ws.add(SELF_DM, f'<@{BOT}> push', thread_ts=root)
    result = _run('watch', '-o')
    assert _lines(result) == [
        STARTUP[0],
        f'  commands are off: no {SLACK_BOT_TOKEN_ENV} to find the app bot user they mention',
    ]
    assert SessionState.load().bot_user is None


def test_watch_has_no_yes_flag(root, ws):
    result = _run('watch', '-y', code=2)
    assert _lines(result)[-1] == "Error: No such option '-y'."


def test_watch_needs_something_staged(ws):
    SessionState.new(session_slug='s').save()
    result = _run('watch', '-o', code=2)
    assert _lines(result)[-1] == 'Error: nothing is staged yet; `slck push` first'


# --- `slck retarget` ---


def test_retarget_resolves_a_channel_name(root, ws):
    ws._channels_by_name_cache = {'new': 'C0NEW'}
    result = _run('retarget', 'launch', '#new')
    assert _lines(result) == [f'retargeted launch → C0NEW (was {PROD})', '  updated the chrome line on its staged OP']
    assert (SessionState.load().target_for('launch'), _git('log', '-1', '--format=%s')) == (
        ThreadTarget(channel='C0NEW'), 'thrds: retarget launch → C0NEW',
    )


def test_retarget_into_a_thread_links_its_arrow(root, ws):
    _run('retarget', 'launch', 'https://ex.slack.com/archives/C0NEW/p1700000000000100')
    assert ws.texts(SELF_DM, root)[0] == 'Draft OP\n\n<https://ex.slack.com/archives/C0NEW/p1700000000000100|→> (<#C0NEW>)'


def test_retarget_refuses_a_posted_thread(root, ws):
    state = SessionState.load()
    state.threads['launch'].state = 'posted'
    state.save()
    result = _run('retarget', 'launch', 'C0NEW', code=2)
    assert _lines(result)[-1] == "Error: launch is posted; its target records where it went. `slck reopen launch` to aim it elsewhere."
    assert ws.writes() == []
