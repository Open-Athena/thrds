"""Self-DM threads as staging (`specs/done/self-dm-staging.md`): `slck init -s dm`, `slck init --from <link>`,
`slck adopt --staging`, `slck thread -m`, and how `push` and `archive` treat staging thrds didn't create.

Runs the verbs end to end against `FakeWorkspace`, an in-memory Slack behind a real `SlackClient`, so each test can
say exactly which messages a verb wrote to.
"""
from __future__ import annotations

import json
import re
import subprocess
from contextlib import closing
from pathlib import Path

import pytest
from click.testing import CliRunner

from tests.fake_workspace import SELF_DM, FakeWorkspace
from thrds import SessionState, ThreadEntry
from thrds.cli import SLACK_TOKEN_ENV, cli
from thrds.slack import display_name
from thrds.state import RemotePointer
from thrds.versions import Session as VersionsSession, engine, raw_json


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(['git', *args], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()


def _run(*args: str, input: str | None = None, code: int = 0):
    result = CliRunner().invoke(cli, ['slack', *args], input=input, catch_exceptions=False)
    assert result.exit_code == code, result.stderr
    return result


def _link(channel: str, ts: str) -> str:
    return f"https://ex.slack.com/archives/{channel}/p{ts.replace('.', '')}"


def _lines(result) -> list[str]:
    return result.stderr.rstrip('\n').split('\n')


@pytest.fixture
def ws(tmp_path, monkeypatch) -> FakeWorkspace:
    monkeypatch.chdir(tmp_path)
    for k, v in {'GIT_AUTHOR_NAME': 'T', 'GIT_AUTHOR_EMAIL': 't@example.com', 'GIT_COMMITTER_NAME': 'T', 'GIT_COMMITTER_EMAIL': 't@example.com'}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv(SLACK_TOKEN_ENV, 'xoxp-fake')
    the_ws = FakeWorkspace()

    def factory(*, token, channel):
        the_ws.channel = channel
        return the_ws

    monkeypatch.setattr('thrds.cli.SlackClient', factory)
    return the_ws


def _draft(ws: FakeWorkspace, channel: str = SELF_DM) -> tuple[str, str, str]:
    """A thread written by hand: an OP and two replies."""
    root = ws.add(channel, 'Draft OP')
    return root, ws.add(channel, 'Reply one', thread_ts=root), ws.add(channel, 'Reply two', thread_ts=root)


@pytest.fixture
def drafted(ws, tmp_path, monkeypatch) -> tuple[str, str, str]:
    """A session made from a hand draft in the self-DM (`init --from`), with the shell in its dir."""
    thread = _draft(ws)
    _run('init', '-G', '-f', _link(SELF_DM, thread[0]), 'launch')
    monkeypatch.chdir(tmp_path / 'slck' / 'launch')
    ws.calls.clear()
    return thread


DRAFT_FILE = 'Draft OP\n\n+++\n\nReply one\n\n+++\n\nReply two\n'


# --- init -s dm ---


@pytest.mark.parametrize('kind', ['dm', 'self'])
def test_init_staging_dm_records_the_self_dm(ws, tmp_path, kind):
    result = _run('init', '-G', '-s', kind, 'notes.md')
    state = SessionState.load(tmp_path / 'slck' / 'notes')
    assert (state.staging_channel, state.staging_kind, state.doc_path) == (SELF_DM, 'dm', 'notes.md')
    assert ws.writes() == [('conversations.open', None)]
    assert _lines(result)[1] == f'Staging: your self-DM, {SELF_DM}'


def test_init_staging_dm_finds_the_dm_with_im_read(ws, tmp_path):
    """Without `im:write`, `conversations.open` is refused; the self-DM is the DM whose user is the token's own."""
    ws.scopes = {'im:read', 'im:history', 'chat:write'}
    _run('init', '-G', '-s', 'dm', 'notes.md')
    state = SessionState.load(tmp_path / 'slck' / 'notes')
    assert (state.staging_channel, state.staging_kind) == (SELF_DM, 'dm')


def test_init_staging_dm_needs_im_write_or_im_read(ws, tmp_path):
    ws.scopes = {'im:history', 'chat:write'}
    result = _run('init', '-G', '-s', 'dm', 'notes.md', code=2)
    assert _lines(result)[-1] == 'Error: finding your self-DM needs the token to have `im:write` or `im:read`'
    assert list(tmp_path.iterdir()) == []


def test_init_staging_dm_needs_a_user_token(ws, tmp_path):
    ws._bot_ids = ('U0BOT', 'B0BOT')
    result = _run('init', '-G', '-s', 'dm', 'notes.md', code=2)
    assert _lines(result)[-1] == 'Error: a bot token has no self-DM; self-DM staging needs a user token (xoxp-…)'
    assert list(tmp_path.iterdir()) == []


# --- init --from ---


def test_init_from_reads_a_hand_draft_into_a_session(ws, tmp_path):
    root, one, two = _draft(ws)
    result = _run('init', '-G', '-f', _link(SELF_DM, root), 'launch')
    session = tmp_path / 'slck' / 'launch'
    assert (session / '01-launch.md').read_text() == DRAFT_FILE
    state = SessionState.load(session)
    assert (state.staging_channel, state.staging_kind, state.doc_path, state.session_slug) == (SELF_DM, 'dm', None, 'launch')
    assert state.threads == {'launch': ThreadEntry(remotes={'staging': RemotePointer(ts=root, msg_ts=[root, one, two], adopted=True)})}
    assert ws.writes() == []
    assert [re.sub(r'session \S+ at \S+', 'session <id> at <dir>', line) for line in _lines(result)] == [
        'staging: initialized (1 file)',
        'prod: initialized empty',
        'upstream: initialized (2 files)',
        'Initialized session <id> at <dir>',
        f'Adopted {_link(SELF_DM, root)} as 01-launch.md; its channel, {SELF_DM}, is staging',
        'cd slck/launch to work on this doc',
    ]
    assert (_git(session, 'log', '--format=%s'), _git(session, 'status', '--porcelain')) == ('thrds: init launch', '')


def test_init_from_a_link_to_a_reply_adopts_its_thread(ws, tmp_path):
    """A link copied from a reply carries its thread's root as `thread_ts`."""
    root, reply, _ = _draft(ws)
    _run('init', '-G', '-f', f'{_link(SELF_DM, reply)}?thread_ts={root}&cid={SELF_DM}', 'launch')
    assert SessionState.load(tmp_path / 'slck' / 'launch').threads['launch'].staging_ts == root


def test_init_from_refuses_a_reply_ts(ws, tmp_path):
    root, reply, _ = _draft(ws)
    result = _run('init', '-G', '-f', _link(SELF_DM, reply), 'launch', code=2)
    assert _lines(result)[-1] == f'Error: {reply} is a reply in the thread rooted at {root}; adopt the thread by its root ts'
    assert list(tmp_path.iterdir()) == []


def test_init_from_refuses_a_thread_with_someone_elses_message(ws, tmp_path):
    root, _, _ = _draft(ws)
    theirs = ws.add(SELF_DM, 'Sounds good', user='U0PAT', thread_ts=root)
    result = _run('init', '-G', '-f', _link(SELF_DM, root), 'launch', code=2)
    assert _lines(result)[-2:] == [
        "Error: 1 message(s) in the thread aren't yours, and Slack lets you edit only your own:",
        f'{theirs}  U0PAT  Sounds good',
    ]
    assert list(tmp_path.iterdir()) == []


# --- push ---


def test_push_edits_only_the_changed_message(drafted, ws):
    root, _, two = drafted
    Path('01-launch.md').write_text('Draft OP\n\n+++\n\nReply one\n\n+++\n\nReply two, revised\n')
    _run('push')
    assert ws.writes() == [('chat.update', two)]
    assert ws.texts(SELF_DM, root) == ['Draft OP', 'Reply one', 'Reply two, revised']


def test_push_dry_run_lists_what_it_would_change(drafted, ws):
    root, _, _ = drafted
    Path('01-launch.md').write_text('Draft OP\n\n+++\n\nReply one, revised\n\n+++\n\nReply two\n\n+++\n\nReply three\n')
    result = _run('push', '-n')
    assert _lines(result) == ['pushed to staging (dry-run): channel=D0SELF', f'  launch: {root}', '    edit [1]', '    post [3]']
    assert ws.writes() == []


def test_push_after_adopting_a_composer_list_plans_nothing(ws, tmp_path, monkeypatch):
    """The composer can leave a trailing space (here after the last item's text); the file can't hold one (message
    bodies are stripped), so read-back must drop it too, or every `push` re-edits the message."""
    root = ws.add(SELF_DM, 'OP')
    reply = ws.add(SELF_DM, 'Intro\n\n• one\n    ◦ two ', thread_ts=root)
    ws.channels[SELF_DM][reply]['blocks'] = [{'type': 'rich_text', 'elements': [
        {'type': 'rich_text_section', 'elements': [{'type': 'text', 'text': 'Intro\n\n'}]},
        {'type': 'rich_text_list', 'style': 'bullet', 'indent': 0, 'border': 0, 'elements': [
            {'type': 'rich_text_section', 'elements': [{'type': 'text', 'text': 'one'}]},
        ]},
        {'type': 'rich_text_list', 'style': 'bullet', 'indent': 1, 'border': 0, 'elements': [
            {'type': 'rich_text_section', 'elements': [{'type': 'text', 'text': 'two'}, {'type': 'text', 'text': ' '}]},
        ]},
    ]}]
    _run('init', '-G', '-f', _link(SELF_DM, root), 'launch')
    monkeypatch.chdir(tmp_path / 'slck' / 'launch')
    assert Path('01-launch.md').read_text() == 'OP\n\n+++\n\nIntro\n\n- one\n    - two\n'
    assert _lines(_run('push', '-n')) == ['pushed to staging (dry-run): channel=D0SELF', f'  launch: {root}']


def test_a_trailing_space_inside_a_composer_list_round_trips(ws, tmp_path, monkeypatch):
    """A list item typed with a trailing space (`example.dev `): the list `push` sends can't carry it (its items are
    trimmed), so the file mustn't either, or after the first `push` that re-sends the message, Slack's copy never
    matches the file again (`diff` says "changed locally" forever, and every `push` re-edits it)."""
    root = ws.add(SELF_DM, 'OP')
    reply = ws.add(SELF_DM, 'Hosts:\n\n• example.dev \n• example.org', thread_ts=root)
    ws.channels[SELF_DM][reply]['blocks'] = [{'type': 'rich_text', 'elements': [
        {'type': 'rich_text_section', 'elements': [{'type': 'text', 'text': 'Hosts:\n\n'}]},
        {'type': 'rich_text_list', 'style': 'bullet', 'indent': 0, 'border': 0, 'elements': [
            {'type': 'rich_text_section', 'elements': [{'type': 'text', 'text': 'example.dev '}]},
            {'type': 'rich_text_section', 'elements': [{'type': 'text', 'text': 'example.org'}]},
        ]},
    ]}]
    _run('init', '-G', '-f', _link(SELF_DM, root), 'launch')
    monkeypatch.chdir(tmp_path / 'slck' / 'launch')
    assert Path('01-launch.md').read_text() == 'OP\n\n+++\n\nHosts:\n\n- example.dev\n- example.org\n'
    # An edit elsewhere in the message, so `push` re-sends the list.
    Path('01-launch.md').write_text(Path('01-launch.md').read_text().replace('Hosts:', 'The hosts:'))
    assert _lines(_run('push')) == ['pushed to staging: channel=D0SELF', f'  launch: {root}', '    edit [1]']
    diff = _run('diff')
    assert (diff.stdout, diff.stderr) == ('', '')
    assert _lines(_run('push', '-n')) == ['pushed to staging (dry-run): channel=D0SELF', f'  launch: {root}']


def test_pull_names_the_users_a_new_reply_mentions(drafted, ws):
    """A reply typed in Slack that mentions people: `pull` records each one's display name once, for the viewer to
    draw `@Alex Doe` where the file has `<@U0ALEX>`. A user `users.info` can't find stays an id."""
    root, _, _ = drafted
    ws.names['U0ALEX'] = 'alex'
    ws.profiles['U0ALEX'] = {'display_name': 'Alex Doe', 'real_name': 'Alexandra Doe'}
    ws.add(SELF_DM, 'Over to <@U0ALEX>, cc <@U0GONE> and <@U0ALEX>', thread_ts=root)
    _run('pull')
    assert Path('01-launch.md').read_text() == DRAFT_FILE + '\n+++\n\nOver to <@U0ALEX>, cc <@U0GONE> and <@U0ALEX>\n'
    assert SessionState.load().user_names == {'U0ALEX': 'Alex Doe'}
    assert _git(Path.cwd(), 'status', '--porcelain') == ''


def test_push_names_the_users_a_draft_mentions(drafted, ws):
    """A draft that mentions someone: `push` records the name (the full name, with no display name set) beside the
    channel names it caches, in the commit it makes."""
    ws.names['U0SAM'] = 'sam'
    ws.profiles['U0SAM'] = {'display_name': '', 'real_name': 'Sam Roe'}
    Path('01-launch.md').write_text(DRAFT_FILE.replace('Reply one', 'Reply one, for <@U0SAM>'))
    _run('push')
    assert SessionState.load().user_names == {'U0SAM': 'Sam Roe'}
    assert _git(Path.cwd(), 'status', '--porcelain') == ''


@pytest.mark.parametrize('user, name', [
    ({'name': 'alex', 'real_name': 'Alexandra Doe', 'profile': {'display_name': 'Alex Doe', 'real_name': 'Alexandra Doe'}}, 'Alex Doe'),
    ({'name': 'alex', 'real_name': 'Alexandra Doe', 'profile': {'display_name': '', 'real_name': 'Alexandra Doe'}}, 'Alexandra Doe'),
    ({'name': 'alex', 'real_name': 'Alexandra Doe', 'profile': {}}, 'Alexandra Doe'),
    ({'name': 'alex'}, 'alex'),
    ({}, None),
])
def test_display_name_is_what_a_mention_shows(user, name):
    assert display_name(user) == name


def test_push_posts_an_added_reply(drafted, ws):
    root, _, _ = drafted
    Path('01-launch.md').write_text(DRAFT_FILE + '\n+++\n\nReply three\n')
    _run('push')
    assert [e for e, _ in ws.writes()] == ['chat.postMessage']
    assert ws.texts(SELF_DM, root) == ['Draft OP', 'Reply one', 'Reply two', 'Reply three']


def test_push_asks_before_deleting_a_reply(drafted, ws):
    root, _, two = drafted
    head = _git(Path.cwd(), 'rev-parse', 'HEAD')
    Path('01-launch.md').write_text('Draft OP\n\n+++\n\nReply one\n')
    result = _run('push', input='n\n', code=1)
    assert _lines(result) == [
        f'push would delete from the staging DM {SELF_DM}:',
        f'  01-launch.md: {two}  Reply two',
        'Delete them? [y/N]: n',
        'Error: nothing pushed',
    ]
    assert (ws.writes(), _git(Path.cwd(), 'rev-parse', 'HEAD')) == ([], head)
    assert ws.texts(SELF_DM, root) == ['Draft OP', 'Reply one', 'Reply two']


def test_push_deletes_a_reply_once_confirmed(drafted, ws):
    root, _, two = drafted
    Path('01-launch.md').write_text('Draft OP\n\n+++\n\nReply one\n')
    _run('push', input='y\n')
    assert ws.writes() == [('chat.delete', two)]
    assert ws.texts(SELF_DM, root) == ['Draft OP', 'Reply one']


def test_push_yes_deletes_without_asking(drafted, ws):
    root, _, two = drafted
    Path('01-launch.md').write_text('Draft OP\n\n+++\n\nReply one\n')
    result = _run('push', '-y')
    assert _lines(result) == ['pushed to staging: channel=D0SELF', f'  launch: {root}', '    delete [2]']
    assert ws.writes() == [('chat.delete', two)]


def test_push_asks_before_deleting_a_thread_whose_file_is_gone(drafted, ws):
    root, _, _ = drafted
    Path('02-extra.md').write_text('Extra OP\n')
    _run('push')
    extra = SessionState.load(Path.cwd()).threads['extra'].staging_ts
    Path('02-extra.md').unlink()
    ws.calls.clear()
    # No `-f` needed: a thread whose file is gone keeps its name from the tracking ref (`02-extra.md`), so the gate
    # doesn't read it as a new `extra.md` changed in Slack.
    result = _run('push', input='n\n', code=1)
    assert _lines(result) == [
        f'push would delete from the staging DM {SELF_DM}:',
        f'  extra: the whole thread ({extra}); its file is gone',
        'Delete them? [y/N]: n',
        'Error: nothing pushed',
    ]
    assert ws.writes() == []


def test_push_refuses_when_slack_changed_since_the_last_pull(drafted, ws):
    root, one, two = drafted
    Path('01-launch.md').write_text('Draft OP\n\n+++\n\nReply one\n\n+++\n\nReply two, revised\n')
    _run('push')
    ws.channels[SELF_DM][one]['text'] = 'Reply one, edited in Slack'
    Path('01-launch.md').write_text('Draft OP, edited here\n\n+++\n\nReply one\n\n+++\n\nReply two, revised\n')
    ws.calls.clear()
    result = _run('push', code=1)
    assert _lines(result)[-1] == (
        'Error: changed in staging since your last pull: 01-launch.md. '
        '`slck pull` to reconcile, or `-f`/`--force` to overwrite.'
    )
    assert ws.writes() == []


def test_pull_brings_back_an_edit_made_in_slack(drafted, ws):
    root, one, _ = drafted
    ws.channels[SELF_DM][one]['text'] = 'Reply one, edited in Slack'
    _run('pull')
    assert Path('01-launch.md').read_text() == 'Draft OP\n\n+++\n\nReply one, edited in Slack\n\n+++\n\nReply two\n'
    assert (_git(Path.cwd(), 'log', '-1', '--format=%s'), ws.writes()) == ('thrds: pull staging', [])


def _staging_msg_ts() -> list[str] | None:
    return SessionState.load(Path.cwd()).threads['launch'].remotes['staging'].msg_ts


def test_adopt_push_and_pull_record_each_staging_messages_ts(drafted, ws):
    """Staging keeps every message's ts, in order, as prod does: what adopting read, what a push wrote, what a pull
    read. The version viewer pairs a thread's messages by them."""
    root, one, two = drafted
    adopted = _staging_msg_ts()
    Path('01-launch.md').write_text(DRAFT_FILE + '\n+++\n\nReply three\n')
    _run('push')
    [three] = [m['ts'] for m in ws._thread(SELF_DM, root)][3:]
    pushed = _staging_msg_ts()
    four = ws.add(SELF_DM, 'Reply four, written in Slack', thread_ts=root)
    _run('pull')
    assert (adopted, pushed, _staging_msg_ts()) == ([root, one, two], [root, one, two, three], [root, one, two, three, four])


def test_a_pulled_rewrite_of_an_adopted_threads_reply_reads_as_an_edit(drafted, ws):
    """Rewritten in Slack past any likeness, a reply is still the same message there: the version viewer pairs it by
    its ts, so the pull reads "[1] edited", not one message removed and another added."""
    _, one, _ = drafted
    ws.channels[SELF_DM][one]['text'] = 'Something else entirely, written over the first reply in Slack'
    _run('pull')
    with closing(VersionsSession(Path.cwd())) as s:
        [pull, *_] = json.loads(engine(raw_json(s, 'launch'), 'timeline'))
    assert (pull['message'], pull['changes']['messages']) == ('thrds: pull staging', [{'slug': 'launch', 'index': 1, 'op': 'edit'}])


@pytest.mark.parametrize('chrome', [
    '→ <#C0BOARD>',
    '→ <#C0BOARD> · <https://ex.slack.com/archives/C0BOARD/p1000000000000100|posted>',
])
def test_pull_leaves_another_sessions_thread_alone(drafted, ws, chrome):
    """Every `-s dm` session stages in the same self-DM, so another one's thread (its OP's chrome line naming a
    target, before or after `promote`) must not be adopted by this one's `pull`."""
    other = ws.add(SELF_DM, f'Another session\'s draft\n\n{chrome}')
    _run('pull')
    state = SessionState.load(Path.cwd())
    assert (sorted(p.name for p in Path.cwd().glob('*.md')), list(state.threads)) == (['01-launch.md'], ['launch'])
    assert other in ws.channels[SELF_DM]


# --- adopt --staging ---


@pytest.fixture
def per_thread(ws, tmp_path) -> Path:
    """A per-thread session with no staging yet."""
    _git(tmp_path, 'init', '-q', '-b', 'main')
    SessionState.new(session_slug='s').save(tmp_path)
    _git(tmp_path, 'add', '.')
    _git(tmp_path, 'commit', '-q', '-m', 'session')
    return tmp_path


def test_adopt_staging_reads_the_thread_into_a_new_file(per_thread, ws):
    root, one, two = _draft(ws)
    result = _run('adopt', '-s', '-c', SELF_DM, '-t', root, 'plan')
    assert (per_thread / '01-plan.md').read_text() == DRAFT_FILE
    state = SessionState.load(per_thread)
    assert (state.staging_channel, state.staging_kind) == (SELF_DM, 'dm')
    assert state.threads == {'plan': ThreadEntry(remotes={'staging': RemotePointer(ts=root, msg_ts=[root, one, two], adopted=True)})}
    assert _lines(result) == [
        f"adopted {SELF_DM} @ {root} as plan's staging thread; wrote 01-plan.md",
        'staging: initialized (1 file)',
        'prod: initialized empty',
        'upstream: initialized (2 files)',
    ]
    assert _git(per_thread, 'log', '-1', '--format=%s') == f'thrds: adopt plan (staging: {SELF_DM} @ {root})'
    assert ws.writes() == []


def test_adopt_staging_from_a_channel_stages_there(per_thread, ws):
    root, _, _ = _draft(ws, 'C0MINE')
    _run('adopt', '-s', '-c', 'C0MINE', '-t', root, 'plan')
    state = SessionState.load(per_thread)
    assert (state.staging_channel, state.staging_kind, state.staging_label) == ('C0MINE', 'channel', 'staging channel C0MINE')


def test_adopt_staging_keeps_an_existing_file(per_thread, ws):
    root, _, _ = _draft(ws)
    (per_thread / '03-plan.md').write_text('Local OP\n')
    result = _run('adopt', '-s', '-c', SELF_DM, '-t', root, 'plan')
    assert (per_thread / '03-plan.md').read_text() == 'Local OP\n'
    assert _lines(result) == [
        "note: Slack's copy differs from 03-plan.md: `slck push -f` makes Slack match the file, "
        "`slck adopt --staging -p` takes Slack's copy instead",
        f"adopted {SELF_DM} @ {root} as plan's staging thread",
        'staging: initialized (1 file)',
        'prod: initialized empty',
        'upstream: not set — first fetch and HEAD disagree (03-plan.md); '
        'resolve with `slck pull -m overwrite` (Slack wins) or `slck push` (local wins)',
    ]


def test_adopt_staging_pull_replaces_the_file_but_keeps_its_frontmatter(per_thread, ws):
    root, _, _ = _draft(ws)
    (per_thread / '03-plan.md').write_text('---\nchannel: C0TARGET\n---\n\nLocal OP\n')
    _run('adopt', '-s', '-p', '-c', SELF_DM, '-t', root, 'plan')
    assert (per_thread / '03-plan.md').read_text() == '---\nchannel: C0TARGET\n---\n\n' + DRAFT_FILE


def test_adopt_staging_refuses_a_thread_outside_the_staging_channel(drafted, ws):
    root = ws.add('C0OTHER', 'Elsewhere')
    result = _run('adopt', '-s', '-c', 'C0OTHER', '-t', root, 'other', code=2)
    assert _lines(result)[-1] == (
        f'Error: this session stages in its staging DM {SELF_DM}, and the thread is in C0OTHER; '
        f'every staging thread lives in the one channel'
    )


def test_adopt_staging_refuses_a_thread_staged_as_another(drafted, ws):
    root, _, _ = drafted
    result = _run('adopt', '-s', '-c', SELF_DM, '-t', root, 'again', code=2)
    assert _lines(result)[-1] == f"Error: {root} is already staged as 'launch'"


def test_adopt_staging_takes_no_parent_thread(drafted, ws):
    result = _run('adopt', '-s', '-c', SELF_DM, '-t', '1.0', '-T', '0.5', 'x', code=2)
    assert _lines(result)[-1] == 'Error: -T/--in-thread is for a posted reply; a staging copy is a thread of its own.'


# --- thread -m ---


def test_thread_markdown_prints_the_thread_as_a_session_file(ws):
    root, _, _ = _draft(ws)
    ws.add(SELF_DM, 'Sounds good', user='U0PAT', thread_ts=root)
    result = _run('thread', '-m', SELF_DM, root)
    assert result.stdout == DRAFT_FILE + '\n+++ @pat\n\nSounds good\n'


def test_thread_markdown_refuses_someone_elses_op(ws):
    root = ws.add('C0PUB', 'Their post', user='U0PAT')
    result = _run('thread', '-m', 'C0PUB', root, code=2)
    assert _lines(result)[-1] == (
        "Error: the thread's first message is @pat's, and a thread file's first message is always yours; "
        "`-j` shows it raw."
    )


# --- archive ---


def _extra(ws) -> tuple[str, str]:
    """A second thread, posted by the session itself: its OP and reply ts."""
    Path('02-extra.md').write_text('Extra OP\n\n+++\n\nExtra reply\n')
    _run('push')
    op = SessionState.load(Path.cwd()).threads['extra'].staging_ts
    [_, reply] = [m['ts'] for m in ws._thread(SELF_DM, op)]
    ws.calls.clear()
    return op, reply


def test_archive_deletes_the_sessions_messages_and_keeps_adopted_threads(drafted, ws):
    root, one, two = drafted
    op, reply = _extra(ws)
    result = _run('archive', '-f', input='y\n')
    assert _lines(result) == [
        'keeping launch: adopted from before the session (`-a` deletes it too)',
        f'archive would delete 2 message(s) from the staging DM {SELF_DM}:',
        f'  extra: {op}  Extra OP',
        f'  extra: {reply}  Extra reply',
        'note: never posted, so Slack will have no copy left: extra. The files stay, but a later `slck pull` would remove them.',
        'Delete them? [y/N]: y',
        f'deleted 2 message(s) from the staging DM {SELF_DM}',
    ]
    assert ws.writes() == [('chat.delete', reply), ('chat.delete', op)]
    assert ws.texts(SELF_DM, root) == ['Draft OP', 'Reply one', 'Reply two']
    state = SessionState.load(Path.cwd())
    assert ({slug: e.remotes for slug, e in state.threads.items()}, state.staging_archived) == (
        {'launch': {'staging': RemotePointer(ts=root, msg_ts=[root, one, two], adopted=True)}, 'extra': {}},
        False,
    )


def test_archive_adopted_deletes_adopted_threads_too(drafted, ws):
    root, one, two = drafted
    op, reply = _extra(ws)
    _run('archive', '-a', '-f', '-y')
    assert ws.writes() == [('chat.delete', reply), ('chat.delete', op), ('chat.delete', two), ('chat.delete', one), ('chat.delete', root)]
    assert ws.channels[SELF_DM] == {}


def test_archive_declined_deletes_nothing(drafted, ws):
    _extra(ws)
    result = _run('archive', '-f', input='n\n', code=1)
    assert (_lines(result)[-1], ws.writes()) == ('Error: nothing deleted', [])


def test_staging_kind_is_validated():
    with pytest.raises(ValueError) as e:
        SessionState.new(staging_kind='pc')
    assert str(e.value) == "Invalid staging_kind 'pc'; must be one of ('dm', 'channel') (or unset)"
