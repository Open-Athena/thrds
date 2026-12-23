"""`slck adopt SLUG -r TS`: take a reply typed by hand in a posted thread as one of the slug's own messages.

`promote` reconciles only the messages it recorded posting (`posted_msg_ts`), so a reply typed in the Slack UI with
the token's identity stays out of its reach (`tests/test_promote_own_thread.py`). Adopting records it, at its place in
the thread, and writes it into the draft at the same index: promote pairs draft messages with `posted_msg_ts` by
position, so the next plan SKIPs every message, and an edit to the adopted one plans a single EDIT.
"""
from __future__ import annotations

import pytest
from click.testing import CliRunner

from thrds import DocMessage, SessionState, ThreadEntry, ThreadTarget
from thrds.chrome import message_ts_from_permalink
from thrds.cli import SLACK_TOKEN_ENV, cli
from thrds.core import ActionType, Message
from thrds.md import parse_thread
from thrds.slack import SlackClient

ROOT = '1.000000'
HAND = '4.000000'  # typed by hand in the Slack UI, between promoted replies 2 and 3 (`[2]` and `[3]` before adopting)
PROMOTED = [ROOT, '2.000000', '3.000000', '5.000000']


class PostedThreadSlack(SlackClient):
    """Transport-stubbed client: a thread promote created (root + 3 replies), with a reply typed by hand by the
    same identity before the last one, and one from someone else."""

    def __init__(self, token: str = 'xoxp-fake', channel: str = 'C0PROD'):
        super().__init__(token=token, channel=channel)
        self.existing = [
            Message(id=ROOT, content='root', editable=True),
            Message(id='2.000000', content='reply 1', editable=True),
            Message(id='3.000000', content='reply 2', editable=True),
            Message(id=HAND, content='typed by hand, with a [link](https://x.example/old)', editable=True),
            Message(id='4.500000', content="someone else's reply", editable=False),
            Message(id='5.000000', content='reply 3', editable=True),
        ]
        self.channels: list[str] = []
        self.posted: list[str] = []
        self.edits: list[tuple[str, str]] = []

    def list_messages(self, thread_id):
        self.channels.append(self.channel)
        assert thread_id == ROOT
        return list(self.existing)

    def post(self, content, thread_id=None, **kw):
        self.posted.append(content)
        return Message(id=f'9.{len(self.posted):06d}', content=content)

    def edit(self, message_id, content, **kw):
        self.edits.append((message_id, content))
        return Message(id=message_id, content=content)

    def permalink(self, message_ts, channel=None):
        return f'https://ex.slack.com/archives/{self.channel}/p{message_ts.replace(".", "")}'


def _state(**threads: ThreadEntry) -> SessionState:
    return SessionState.new(session_slug='s', staging_channel='C0STAGE', threads=threads)


def _posted(msg_ts=PROMOTED, thread_ts: str | None = None) -> ThreadEntry:
    entry = ThreadEntry(staging_ts='7.7', posted_ts=msg_ts[0], posted_msg_ts=list(msg_ts), state='posted')
    entry.target = ThreadTarget(channel='C0PROD', thread_ts=thread_ts)
    return entry


# --- `SlackClient.adopt_reply` ---


def test_adopt_reply_records_it_in_thread_order_and_returns_its_index():
    client, state = PostedThreadSlack(channel='C0STAGE'), _state(t=_posted())
    assert client.adopt_reply(state, 't', HAND) == (3, DocMessage(content='typed by hand, with a [link](https://x.example/old)'))
    assert state.threads['t'].posted_msg_ts == [ROOT, '2.000000', '3.000000', HAND, '5.000000']
    assert (client.channels, client.channel) == (['C0PROD'], 'C0STAGE')
    assert (state.threads['t'].posted_ts, client.posted, client.edits) == (ROOT, [], [])


def test_adopt_reply_keeps_its_reactions_line():
    client, state = PostedThreadSlack(), _state(t=_posted())
    client.existing[3] = Message(id=HAND, content='typed by hand', editable=True, reactions=('white_check_mark',))
    assert client.adopt_reply(state, 't', HAND) == (3, DocMessage(content='typed by hand\n\n<!-- reactions: white_check_mark -->'))


def test_adopt_reply_in_a_shared_thread_before_ours_becomes_the_first_of_ours():
    client, state = PostedThreadSlack(), _state(t=_posted(msg_ts=['5.000000'], thread_ts=ROOT))
    client.existing[0] = Message(id=ROOT, content="someone else's root", editable=False)
    assert client.adopt_reply(state, 't', HAND)[0] == 0
    entry = state.threads['t']
    assert (entry.posted_msg_ts, entry.posted_ts, entry.posted_url, entry.target) == (
        [HAND, '5.000000'], HAND, 'https://ex.slack.com/archives/C0PROD/p4000000', ThreadTarget(channel='C0PROD', thread_ts=ROOT),
    )


@pytest.mark.parametrize('ts, threads, error', [
    ('3.000000', {'t': _posted()}, "3.000000 is already t's message"),
    ('4.500000', {'t': _posted()}, "4.500000 was posted by someone else: promote can't edit it, so it can't be t's"),
    ('6.000000', {'t': _posted()}, "no message 6.000000 in t's posted thread (1.000000 in C0PROD)"),
    (HAND, {'t': _posted(), 'u': _posted(msg_ts=[HAND], thread_ts=ROOT)}, "4.000000 is u's message"),
    (HAND, {'t': ThreadEntry(staging_ts='7.7')}, "t has no posted messages on record: there's no posted thread to adopt a reply from"),
])
def test_adopt_reply_refuses(ts: str, threads: dict, error: str):
    client, state = PostedThreadSlack(), _state(**threads)
    before = {slug: e.posted_msg_ts for slug, e in state.threads.items()}
    with pytest.raises(ValueError) as e:
        client.adopt_reply(state, 't', ts)
    assert str(e.value) == error
    assert {slug: e.posted_msg_ts for slug, e in state.threads.items()} == before


def test_message_ts_from_permalink_is_the_message_not_its_thread():
    url = 'https://ex.slack.com/archives/C0PROD/p4000000?thread_ts=1.000000&cid=C0PROD'
    assert (message_ts_from_permalink(url), message_ts_from_permalink('https://ex.slack.com/archives/C0PROD')) == (HAND, None)


# --- `slck adopt -r`, then `promote` ---


DRAFT = 'root\n\n+++\n\nreply 1\n\n+++\n\nreply 2\n\n+++\n\nreply 3\n'


@pytest.fixture
def session(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv(SLACK_TOKEN_ENV, 'xoxp-fake')
    (tmp_path / '01-t.md').write_text(DRAFT)
    _state(t=_posted()).save(tmp_path)
    client = PostedThreadSlack()
    monkeypatch.setattr('thrds.cli.SlackClient', lambda *, token, channel: client)
    return tmp_path, client


def _run(*args):
    return CliRunner().invoke(cli, ['slack', *args])


def _plan(client: PostedThreadSlack, path, state: SessionState) -> list[tuple[ActionType, str | None]]:
    thread = parse_thread(path.read_text(), slug='t').thread
    result = client.promote_thread('t', thread, state.threads['t'].target, state, dry_run=True)
    return [(a.type, a.message_id) for a in result.actions]


@pytest.mark.parametrize('arg', [HAND, 'https://ex.slack.com/archives/C0PROD/p4000000?thread_ts=1.000000&cid=C0PROD'])
def test_adopt_r_writes_the_reply_into_the_draft_at_its_place(session, arg: str):
    d, client = session
    r = _run('adopt', 't', '-r', arg)
    assert (r.exit_code, r.output.splitlines()) == (0, [
        f'adopted {HAND} into t as [3]; wrote 01-t.md',
        '  edit it there, then `slck push` and `slck promote -n t`',
    ])
    assert (d / '01-t.md').read_text() == (
        'root\n\n+++\n\nreply 1\n\n+++\n\nreply 2\n\n+++\n\ntyped by hand, with a [link](https://x.example/old)\n\n+++\n\nreply 3\n'
    )
    state = SessionState.load(d)
    assert state.threads['t'].posted_msg_ts == [ROOT, '2.000000', '3.000000', HAND, '5.000000']
    assert _plan(client, d / '01-t.md', state) == [
        (ActionType.SKIP, ROOT), (ActionType.SKIP, '2.000000'), (ActionType.SKIP, '3.000000'),
        (ActionType.SKIP, HAND), (ActionType.SKIP, '5.000000'),
    ]


def test_an_edit_to_the_adopted_reply_plans_one_edit(session):
    d, client = session
    assert _run('adopt', 't', '-r', HAND).exit_code == 0
    path = d / '01-t.md'
    path.write_text(path.read_text().replace('https://x.example/old', 'https://x.example/new'))
    assert _plan(client, path, SessionState.load(d)) == [
        (ActionType.SKIP, ROOT), (ActionType.SKIP, '2.000000'), (ActionType.SKIP, '3.000000'),
        (ActionType.EDIT, HAND), (ActionType.SKIP, '5.000000'),
    ]


@pytest.mark.parametrize('args, error', [
    (('-r', HAND, '-c', 'C0PROD'), "Error: -r/--reply takes only SLUG: the channel and thread are SLUG's posted thread"),
    (('-r', 'https://ex.slack.com/archives/C0PROD'), "Error: -r/--reply: 'https://ex.slack.com/archives/C0PROD' is neither a message ts (digits.digits) nor a link to a message"),
    (('-c', 'C0PROD'), 'Error: -c/--channel and -t/--ts are required, unless -r/--reply'),
])
def test_adopt_usage_errors(session, args: tuple[str, ...], error: str):
    d, _ = session
    r = _run('adopt', 't', *args)
    assert (r.exit_code, r.output.splitlines()[-1]) == (2, error)
    assert (d / '01-t.md').read_text() == DRAFT


def test_adopt_r_of_a_foreign_reply_changes_nothing(session):
    d, _ = session
    r = _run('adopt', 't', '-r', '4.500000')
    assert (r.exit_code, r.output) == (1, "Error: 4.500000 was posted by someone else: promote can't edit it, so it can't be t's\n")
    assert ((d / '01-t.md').read_text(), SessionState.load(d).threads['t'].posted_msg_ts) == (DRAFT, PROMOTED)
