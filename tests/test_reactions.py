"""Own reactions as desired state (`thrds.reactions`, `specs/done/reactions.md` §1): the trailing
``<!-- reactions: … -->`` line, `core.sync`'s reactions pass, and Slack's push and read-back."""
from __future__ import annotations

from dataclasses import replace

import pytest

from thrds import Action, ActionType, Doc, DocMessage, DocThread, Message, SyncOptions, Thread, sync
from thrds.reactions import join, plan, split, strip

from thrds import ThreadEntry, ThreadTarget
from thrds.slack import SlackClient

from .test_chrome_sync import _client as _chrome_client, _promote_client, _state as _chrome_state, _thread as _chrome_thread
from .test_doc_sync import _make_client, _new_state
from .test_sync import MockClient


@pytest.mark.parametrize('content, expected', [
    ('Pick a day:\n\n<!-- reactions: one two three -->', ('Pick a day:', ('one', 'two', 'three'))),
    ('Body\n<!--reactions: :+1: ✅ 👀-->\n', ('Body', ('+1', 'white_check_mark', 'eyes'))),
    ('Body\n\n<!-- reactions: -->', ('Body', ())),
    ('Body\n\n<!-- reactions: custom-emoji thumbsup::skin-tone-3 -->', ('Body', ('custom-emoji', 'thumbsup::skin-tone-3'))),
    ('Body without one', ('Body without one', None)),
    ('<!-- reactions: one -->\n\nNot last', ('<!-- reactions: one -->\n\nNot last', None)),
])
def test_split(content, expected):
    assert split(content) == expected


def test_split_rejects_what_isnt_an_emoji():
    with pytest.raises(ValueError) as e:
        split('Body\n\n<!-- reactions: one Two! -->')
    assert str(e.value) == "reactions: 'Two!' is not an emoji or a Slack emoji name"


@pytest.mark.parametrize('names', [('one', 'two'), (), None])
def test_join_is_splits_inverse(names):
    assert split(join('Body', names)) == ('Body', names)


def test_join():
    assert [join('Body', ('one', 'two')), join('Body', ()), join('Body', None)] == [
        'Body\n\n<!-- reactions: one two -->',
        'Body\n\n<!-- reactions: -->',
        'Body',
    ]


def test_strip_leaves_a_message_without_the_line_alone():
    msgs, wanted = strip([DocMessage('OP\n\n<!-- reactions: one -->'), DocMessage('Reply'), DocMessage('R2\n\n<!-- reactions: -->')])
    assert (msgs, wanted) == ([DocMessage('OP'), DocMessage('Reply'), DocMessage('R2')], [('one',), None, ()])


@pytest.mark.parametrize('want, have, expected', [
    (('one', 'two', 'three'), (), (('one', 'two', 'three'), ())),
    (('one', 'three'), ('two', 'one'), (('three',), ('two',))),
    # Spellings of one emoji are one reaction: Slack reads `+1` back for a `thumbsup` (or 👍) added.
    (('thumbsup', 'heart'), ('+1', 'heart'), ((), ())),
    (('one', 'one'), (), (('one',), ())),
    ((), ('eyes', 'tada'), ((), ('eyes', 'tada'))),
])
def test_plan(want, have, expected):
    assert plan(want, have) == expected


class ReactingClient(MockClient):
    """`MockClient` whose messages carry own reactions; records reaction calls in order."""
    def __init__(self, threads=None):
        super().__init__(threads)
        self._next_id = 1 + sum(len(msgs) for msgs in self.threads.values())
        self.reacted: list[tuple[str, str, str]] = []

    def edit(self, message_id, content, *, images=()):
        kept = next(m.reactions for msgs in self.threads.values() for m in msgs if m.id == message_id)
        return replace(super().edit(message_id, content), reactions=kept)

    def add_reaction(self, message_id: str, name: str) -> None:
        self.reacted.append(('+', message_id, name))

    def remove_reaction(self, message_id: str, name: str) -> None:
        self.reacted.append(('-', message_id, name))


def _thread() -> dict[str, list[Message]]:
    return {'1': [
        Message(id='1', content='OP', reactions=('eyes',)),
        Message(id='2', content='Reply', reactions=('one',)),
    ]}


def _react(i: int, mid: str, add=(), remove=()) -> Action:
    return Action(type=ActionType.REACT, index=i, message_id=mid, add=tuple(add), remove=tuple(remove))


def test_sync_converges_own_reactions_after_the_content():
    client = ReactingClient(_thread())
    result = sync(client, Thread(['OP', 'Reply, edited', 'New']), thread_id='1', options=SyncOptions(reactions=[('one', 'two'), None, ('tada',)]))
    assert [a for a in result.actions if a.type is ActionType.REACT] == [
        _react(0, '1', add=['one', 'two'], remove=['eyes']),
        _react(2, '3', add=['tada']),
    ]
    assert client.reacted == [('+', '1', 'one'), ('+', '1', 'two'), ('-', '1', 'eyes'), ('+', '3', 'tada')]


def test_an_edited_message_keeps_its_reactions():
    client = ReactingClient(_thread())
    result = sync(client, Thread(['OP', 'Reply, edited']), thread_id='1', options=SyncOptions(reactions=[('eyes',), ('one', 'two')]))
    assert [(a.type, a.index) for a in result.actions] == [(ActionType.SKIP, 0), (ActionType.EDIT, 1), (ActionType.REACT, 1)]
    assert client.reacted == [('+', '2', 'two')]


def test_dry_run_plans_reactions_without_calls():
    client = ReactingClient(_thread())
    result = sync(client, Thread(['OP', 'Reply', 'New']), thread_id='1', options=SyncOptions(dry_run=True, reactions=[(), ('one',), ('one',)]))
    assert ([a.format(color=False) for a in result.actions], client.reacted) == (
        ['SKIP [0] (unchanged)', 'SKIP [1] (unchanged)', 'POST [2]\n  +New', 'REACT [0] -eyes', 'REACT [2] +one'],
        [],
    )


def test_without_reactions_option_nothing_is_read_or_changed():
    client = ReactingClient(_thread())
    result = sync(client, Thread(['OP', 'Reply']), thread_id='1')
    assert ([a.type for a in result.actions], client.reacted) == ([ActionType.SKIP, ActionType.SKIP], [])


def _replies_with(reactions: list[list[dict]]) -> dict[str, list[dict]]:
    texts = ['OP', 'Reply']
    return {'5.0': [
        {'ts': f'5.{i}', 'text': t, 'user': 'U_ME', 'reactions': r}
        for i, (t, r) in enumerate(zip(texts, reactions))
    ]}


def _reaction_calls(client) -> list[tuple[str, dict]]:
    return [(e, d) for e, d, _ in client.calls if e.startswith('reactions.')]


def test_slack_push_sends_the_body_and_converges_the_line(tmp_path, monkeypatch):
    replies = _replies_with([
        [{'name': 'eyes', 'users': ['U_ME'], 'count': 1}, {'name': '+1', 'users': ['U_OTHER'], 'count': 1}],
        [{'name': 'one', 'users': ['U_OTHER', 'U_ME'], 'count': 2}],
    ])
    client, posted, edited, _, _, _ = _make_client(existing_replies=replies)
    for e in ('reactions.add', 'reactions.remove'):
        client._handlers[e] = lambda data, _m: {'ok': True}
    state = _new_state(tmp_path, monkeypatch, staging_channel='C_STAGING')
    state.staging_threads = {'t': '5.0'}
    doc = Doc(threads=[DocThread(slug='t', messages=[
        DocMessage('OP\n\n<!-- reactions: one two -->'),
        DocMessage('Reply'),
    ])])
    result = client.sync_doc_staging(doc, state)
    assert (posted, edited) == ([], [])
    assert [(a.type, a.index, a.reaction_changes()) for a in result.thread_results['t'].actions if a.type is ActionType.REACT] == [
        (ActionType.REACT, 0, '+one +two -eyes'),
    ]
    assert _reaction_calls(client) == [
        ('reactions.add', {'channel': 'C_STAGING', 'timestamp': '5.0', 'name': 'one'}),
        ('reactions.add', {'channel': 'C_STAGING', 'timestamp': '5.0', 'name': 'two'}),
        ('reactions.remove', {'channel': 'C_STAGING', 'timestamp': '5.0', 'name': 'eyes'}),
    ]


def test_slack_read_back_writes_own_reactions_only():
    replies = _replies_with([
        [{'name': 'eyes', 'users': ['U_ME'], 'count': 1}, {'name': '+1', 'users': ['U_OTHER'], 'count': 1}],
        [{'name': '+1', 'users': ['U_OTHER'], 'count': 1}],
    ])
    client, *_ = _make_client(existing_replies=replies)
    client.channel = 'C_STAGING'
    assert [m.content for m in client._pull_thread_docmessages('5.0')] == ['OP\n\n<!-- reactions: eyes -->', 'Reply']


def _staging_push(monkeypatch, tmp_path, op: str) -> list[dict]:
    """A staging push of draft ``a`` (live OP ``Body.``, no footer yet) with chrome on: every call it makes."""
    monkeypatch.chdir(tmp_path)
    client = _chrome_client()
    calls: list[dict] = []

    def fake_request(endpoint, data=None, **kw):
        calls.append({'endpoint': endpoint, **(data or {})})
        if endpoint == 'conversations.replies':
            return {'messages': [{'ts': '1.1', 'text': 'Body.', 'user': 'U0ME'}]}
        return {'ok': True, 'ts': '1.1'}

    monkeypatch.setattr(client, '_request', fake_request)
    monkeypatch.setattr(SlackClient, 'bot_ids', property(lambda self: ('U0ME', None)))
    state = _chrome_state(staging_channel='C0S', threads={'a': ThreadEntry(staging_ts='1.1', target=ThreadTarget(channel='C0T'))})
    client.sync_threads_staging([_chrome_thread('a', op)], state, pace=0.0, filenames={'a': '01-a.md'})
    return calls


def test_staging_chrome_still_finds_an_op_with_a_reactions_line(monkeypatch, tmp_path):
    """Chrome is keyed by the OP's content: the key is the body, the line stripped, as the post is."""
    plain = _staging_push(monkeypatch, tmp_path, 'Body.')
    reacting = _staging_push(monkeypatch, tmp_path, 'Body.\n\n<!-- reactions: one -->')
    updates = [{k: v for k, v in c.items() if k in ('endpoint', 'text')} for c in plain if c['endpoint'] == 'chat.update']
    assert updates == [{'endpoint': 'chat.update', 'text': 'Body.\n\n→ <#C0T> · <https://gist.github.com/abc123#file-01-a-md|01-a.md>'}]
    assert [c for c in reacting if c['endpoint'] != 'reactions.add'] == plain
    assert [c for c in reacting if c['endpoint'] == 'reactions.add'] == [{'endpoint': 'reactions.add', 'channel': 'C0S', 'timestamp': '1.1', 'name': 'one'}]


def test_promote_checks_for_a_footer_above_the_reactions_line(monkeypatch, tmp_path):
    client, sent = _promote_client(monkeypatch, tmp_path)
    state = _chrome_state(threads={'a': ThreadEntry(target=ThreadTarget(channel='C0P'))})
    with pytest.raises(ValueError):
        client.promote_thread('a', _chrome_thread('a', 'Body.\n\n→ <#C0T>\n\n<!-- reactions: one -->'), ThreadTarget(channel='C0P'), state, pace=0.0)
    assert sent == []


def test_promote_posts_the_body_then_reacts(monkeypatch, tmp_path):
    client, sent = _promote_client(monkeypatch, tmp_path)
    state = _chrome_state(threads={'a': ThreadEntry(target=ThreadTarget(channel='C0P'))})
    client.promote_thread('a', _chrome_thread('a', 'Body.\n\n<!-- reactions: one ✅ -->'), ThreadTarget(channel='C0P'), state, pace=0.0)
    assert [(s['endpoint'], s.get('text') or s.get('name')) for s in sent if s['endpoint'] in ('chat.postMessage', 'reactions.add')] == [
        ('chat.postMessage', 'Body.'),
        ('reactions.add', 'one'),
        ('reactions.add', 'white_check_mark'),
    ]


def test_push_summary_lists_reaction_changes(capsys):
    from thrds.cli import _print_sync_summary
    from thrds.core import SyncResult
    from thrds.doc import DocSyncResult
    actions = [
        Action(type=ActionType.SKIP, index=0, message_id='5.0'),
        Action(type=ActionType.EDIT, index=1, message_id='5.1'),
        _react(0, '5.0', add=['one', 'two'], remove=['eyes']),
    ]
    result = DocSyncResult(channel='C_S', preamble_ts=None, thread_ts_by_slug={'poll': '5.0'}, thread_results={'poll': SyncResult(thread_id='5.0', message_ids=['5.0', '5.1'], actions=actions)})
    _print_sync_summary('push', result)
    assert capsys.readouterr().err.split('\n') == [
        'push: channel=C_S',
        '  poll: 5.0',
        '    edit [1]',
        '    react [0] +one +two -eyes',
        '',
    ]


def test_pull_of_a_promoted_thread_keeps_its_reactions_line(monkeypatch):
    """Prod is read through `list_messages`, whose content leaves the line out (it's what `sync` compares): the
    file must get it back, as the staging read-back writes it."""
    from thrds import remotes
    client = _chrome_client()
    monkeypatch.setattr(SlackClient, 'bot_ids', property(lambda self: ('U0ME', None)))
    monkeypatch.setattr(client, '_request', lambda endpoint, data=None, **kw: {'messages': [
        {'ts': '9.9', 'text': 'Body.', 'user': 'U0ME', 'reactions': [
            {'name': 'one', 'users': ['U0ME'], 'count': 1}, {'name': '+1', 'users': ['U0ALICE'], 'count': 1},
        ]},
    ]})
    state = _chrome_state(threads={'a': ThreadEntry(target=ThreadTarget(channel='C0P'), state='posted', posted_ts='9.9', posted_msg_ts=['9.9'])})
    [thread] = client.pull_thread_states(remotes.resolve(state)['prod'], state)
    assert [m.content for m in thread.messages] == ['Body.\n\n<!-- reactions: one -->']


# --- §2: others' reactions, recorded on pull ---


def _reading_client(monkeypatch, messages: list[dict], names: dict[str, str]):
    """A client that has read ``messages`` (one thread) and resolves user ids through ``names``."""
    from thrds.slack import SlackApiError
    client = _chrome_client()
    monkeypatch.setattr(SlackClient, 'bot_ids', property(lambda self: ('U0ME', None)))

    def fake_request(endpoint, data=None, **kw):
        if endpoint == 'users.info':
            if data['user'] not in names:
                raise SlackApiError('users.info', 'user_not_found')
            return {'user': {'name': names[data['user']]}}
        return {'messages': messages}

    monkeypatch.setattr(client, '_request', fake_request)
    client.list_messages('9.9')
    return client


_READ = [
    {'ts': '9.9', 'text': 'OP', 'user': 'U0ME', 'reactions': [
        {'name': '+1', 'users': ['U0ALICE', 'U0ME', 'U0GONE'], 'count': 5},
        {'name': 'one', 'users': ['U0ME'], 'count': 1},
    ]},
    {'ts': '9.10', 'text': 'Reply', 'user': 'U0ME'},
]


def test_others_reactions_names_who_reacted(monkeypatch):
    """Not the identity's own; an unresolvable user as their id; users Slack didn't list as `+N`."""
    client = _reading_client(monkeypatch, _READ, {'U0ALICE': 'alice'})
    assert [client.others_reactions(ts) for ts in ('9.9', '9.10', '1.1')] == [{'+1': ['alice', 'U0GONE', '+2']}, {}, None]


def test_pull_records_others_reactions_in_the_prod_pointer(monkeypatch):
    from thrds.cli import _record_others_reactions
    client = _reading_client(monkeypatch, _READ, {'U0ALICE': 'alice', 'U0GONE': 'gone'})
    state = _chrome_state(threads={
        'a': ThreadEntry(target=ThreadTarget(channel='C0P'), state='posted', posted_ts='9.9', posted_msg_ts=['9.9', '9.10']),
        'b': ThreadEntry(target=ThreadTarget(channel='C0P'), state='posted', posted_ts='8.8', posted_msg_ts=['8.8']),
    })
    state.threads['b'].remotes['prod'].reactions = {'8.8': {'tada': ['carol']}}
    _record_others_reactions(client, state, 'prod')
    assert [state.threads[s].remotes['prod'].reactions for s in ('a', 'b')] == [
        {'9.9': {'+1': ['alice', 'gone', '+2']}},
        {'8.8': {'tada': ['carol']}},
    ]


def test_recorded_reactions_round_trip_through_thrds_yml(tmp_path):
    from thrds import SessionState
    state = SessionState.new(doc_path=None)
    state.threads['a'] = ThreadEntry(target=ThreadTarget(channel='C0P'), state='posted', posted_ts='9.9', posted_msg_ts=['9.9'])
    state.threads['a'].remotes['prod'].reactions = {'9.9': {'+1': ['alice', '+2']}}
    state.save(tmp_path)
    assert SessionState.load(tmp_path).threads['a'].remotes['prod'].reactions == {'9.9': {'+1': ['alice', '+2']}}
