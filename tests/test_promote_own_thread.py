"""Re-promoting a thread whose root is ours must reconcile only the messages promote posted.

A reply typed by hand in the Slack UI, with the same identity as the token, is editable by that token just like
promote's own posts. Only ``entry.posted_msg_ts`` (the root and replies promote posted) tells them apart, so it
scopes the reconcile in an owned thread exactly as it does in a shared one
(``specs/done/promote-shared-thread-safety.md``): the hand-typed reply is preserved in place, never edited or
deleted, and new draft messages are posted after it.
"""
from __future__ import annotations

from thrds import DocMessage, DocThread, SessionState, ThreadEntry, ThreadTarget
from thrds.core import ActionType, Message
from thrds.slack import SlackClient

ROOT = '1.000000'
PROMOTED = [ROOT, '2.000000', '3.000000']


class OwnThreadSlack(SlackClient):
    """Transport-stubbed client: a thread promote created (root + 2 replies), then a reply typed by hand with the
    same identity, so it's editable too."""

    def __init__(self):
        super().__init__(token='xoxp-fake', channel='C0PROD')
        self.existing = [
            Message(id=ROOT, content='root', editable=True),
            Message(id='2.000000', content='reply 1', editable=True),
            Message(id='3.000000', content='reply 2', editable=True),
            Message(id='4.000000', content='typed by hand in the Slack UI', editable=True),
        ]
        self.posted: list[tuple[str, str | None]] = []
        self.edits: list[tuple[str, str]] = []
        self.deletes: list[str] = []

    def list_messages(self, thread_id):
        return list(self.existing)

    def post(self, content, thread_id=None, **kw):
        self.posted.append((content, thread_id))
        return Message(id=f'9.{len(self.posted):06d}', content=content)

    def edit(self, message_id, content, **kw):
        self.edits.append((message_id, content))
        return Message(id=message_id, content=content)

    def delete(self, message_id, **kw):
        self.deletes.append(message_id)

    def permalink(self, message_ts, channel=None):
        return f'https://ex.slack.com/p{message_ts}'


def _promote(client: OwnThreadSlack, contents: list[str], dry_run: bool = False):
    entry = ThreadEntry(staging_ts='5.5', posted_ts=ROOT, posted_msg_ts=list(PROMOTED), state='posted')
    state = SessionState.new(session_slug='s', staging_channel='C0STAGE', threads={'t': entry})
    thread = DocThread(slug='t', messages=[DocMessage(content=c) for c in contents])
    target = ThreadTarget(channel='C0PROD', thread_ts=None)
    result = client.promote_thread('t', thread, target, state, dry_run=dry_run)
    return result, state.thread('t')


def test_repromote_posts_a_new_draft_message_after_a_reply_typed_by_hand():
    client = OwnThreadSlack()
    result, entry = _promote(client, ['root', 'reply 1', 'reply 2', 'reply 3'])
    assert [(a.type, a.message_id) for a in result.actions] == [
        (ActionType.SKIP, ROOT),
        (ActionType.SKIP, '2.000000'),
        (ActionType.SKIP, '3.000000'),
        (ActionType.POST, None),
    ]
    assert (client.posted, client.edits, client.deletes) == ([('reply 3', ROOT)], [], [])
    assert entry.posted_msg_ts == [*PROMOTED, '9.000001']


def test_repromote_plan_leaves_a_reply_typed_by_hand_out():
    client = OwnThreadSlack()
    result, entry = _promote(client, ['root', 'reply 1', 'reply 2', 'reply 3'], dry_run=True)
    assert [a.type for a in result.actions] == [ActionType.SKIP, ActionType.SKIP, ActionType.SKIP, ActionType.POST]
    assert (client.posted, client.edits, client.deletes) == ([], [], [])
    assert entry.posted_msg_ts == PROMOTED


def test_repromote_deletes_a_dropped_draft_message_but_not_a_reply_typed_by_hand():
    client = OwnThreadSlack()
    result, entry = _promote(client, ['root', 'reply 1'])
    assert [(a.type, a.message_id) for a in result.actions] == [
        (ActionType.DELETE, '3.000000'),
        (ActionType.SKIP, ROOT),
        (ActionType.SKIP, '2.000000'),
    ]
    assert (client.posted, client.edits, client.deletes) == ([], [], ['3.000000'])
    assert entry.posted_msg_ts == [ROOT, '2.000000']
