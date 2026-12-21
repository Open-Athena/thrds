"""Messages with Markdown lists through `SlackClient` (`specs/done/slack-rich-text-lists.md`): `post` / `edit` send
their prose as ``rich_text`` blocks (real bullets), `_message_markdown` reads them back exactly, and `core.sync`
converges on `SlackClient.canonical`."""
from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path

import pytest

from thrds.core import ActionType, Thread, sync
from thrds.slack import SlackClient
from thrds.richblocks import block

from tests.test_slack_tables import FOOTER, TABLE, TABLE_BLOCK, _FakeSlackClient, section

CARD = 'https://example.com/card.png'
IMAGE = {'type': 'image', 'image_url': CARD, 'alt_text': 'card'}
LIST = 'Plan:\n- **one**\n    - two, [link](https://example.com/2)\n- three'
WIRE = 'Plan:\n- *one*\n    - two, <https://example.com/2|link>\n- three'


COMPOSER = Path(__file__).parent / 'fixtures' / 'slack-rich-lists' / 'c01-composer-nested.json'


def test_composer_nested_list_round_trips():
    """A nested list typed in Slack's composer (`c01-composer-nested`, captured live; the custom emoji renamed):
    read-back gives the Markdown a thread file holds, and sending that Markdown (the emoji as a session writes it)
    gives the composer's blocks, apart from the defaults it spells out (`indent: 0`, `border: 0`) and the trailing
    space it left, which a file can't hold."""
    stored = json.loads(COMPOSER.read_text())['steps'][0]['stored']
    assert SlackClient._message_markdown(stored) == 'test reply 1\n\n- test **bold**\n    - *l2* :custom:'
    expected = deepcopy(stored['blocks'][0]['elements'])
    for e in expected[1:]:
        del e['border']
    del expected[1]['indent']
    assert expected[2]['elements'][0]['elements'].pop() == {'type': 'text', 'text': ' '}
    md = 'test reply 1\n\n- test **bold**\n    - *l2* ![:custom:](emoji-custom.png)'
    assert block(md)['elements'] == expected


def read_back(client: _FakeSlackClient, ts: str) -> str:
    return SlackClient._message_markdown(client.messages[ts])


def test_post_sends_a_list_as_rich_text_and_reads_it_back():
    client = _FakeSlackClient()
    ts = client.post(LIST).id
    data = client.payload('chat.postMessage')
    assert (data['text'], data['blocks']) == (WIRE, [block(LIST)])
    assert read_back(client, ts) == LIST


@pytest.mark.parametrize('content', [
    LIST,
    'Plain **prose**, no list.',
    f'Before:\n- a\n\n{TABLE}\n\nAfter:\n1. b\n\n![card]({CARD})',
    f'Prose, then an image.\n\n![card]({CARD})',
])
def test_message_payload_is_what_post_sends(content):
    """`message_payload` (what the version viewer shows) is `post`'s body: the request, less its channel."""
    client = _FakeSlackClient()
    client.post(content)
    sent = {k: v for k, v in client.payload('chat.postMessage').items() if k != 'channel'}
    assert (client.message_payload(content), client.endpoints()) == (sent, ['chat.postMessage'])


def test_post_list_with_a_table_and_an_image():
    client = _FakeSlackClient()
    content = f'Before:\n- a\n\n{TABLE}\n\nAfter:\n1. b\n\n![card]({CARD})'
    ts = client.post(content).id
    assert client.payload('chat.postMessage')['blocks'] == [block('Before:\n- a'), TABLE_BLOCK, block('After:\n1. b'), IMAGE]
    assert read_back(client, ts) == content


def test_nested_note_after_a_table_stays_nested():
    """An item nested under one above a table, continuing after it, goes out (and reads back) nested."""
    client = _FakeSlackClient()
    content = f'- a\n\n{TABLE}\n\n    - note on a\n- b'
    ts = client.post(content).id
    assert client.payload('chat.postMessage')['blocks'] == [block('- a'), TABLE_BLOCK, block('    - note on a\n- b')]
    assert client.payload('chat.postMessage')['blocks'][2]['elements'][0]['indent'] == 1
    assert read_back(client, ts) == content
    assert client.canonical(content) == content


def test_prose_without_a_list_beside_a_list_is_rich_text_too():
    """A message doesn't switch between ``section`` and ``rich_text``: every prose segment goes as ``rich_text``."""
    client = _FakeSlackClient()
    client.post(f'No list here.\n\n{TABLE}\n\n- a list')
    assert client.payload('chat.postMessage')['blocks'] == [block('No list here.'), TABLE_BLOCK, block('- a list')]


def test_no_list_is_plain_text_as_before():
    client = _FakeSlackClient()
    client.post('Just *text* - with a hyphen.')
    data = client.payload('chat.postMessage')
    assert (data['text'], 'blocks' in data) == ('Just _text_ - with a hyphen.', False)


def test_switch_off_sends_mrkdwn():
    client = _FakeSlackClient(rich_lists=False)
    client.post(LIST)
    data = client.payload('chat.postMessage')
    assert (data['text'], 'blocks' in data) == (WIRE, False)
    assert client.canonical('* a\n  * b') == '* a\n  * b'


def test_switch_reads_the_env(monkeypatch):
    monkeypatch.setenv('THRDS_RICH_LISTS', '0')
    assert _FakeSlackClient().rich_lists is False
    monkeypatch.setenv('THRDS_RICH_LISTS', '1')
    assert _FakeSlackClient().rich_lists is True


def test_raw_does_not_lift():
    client = _FakeSlackClient()
    client.post('- a', raw=True)
    data = client.payload('chat.postMessage')
    assert (data['text'], 'blocks' in data) == ('- a', False)


def test_edit_adds_and_then_clears_rich_text():
    client = _FakeSlackClient()
    ts = client.post('Plain.').id
    client.edit(ts, LIST)
    assert client.payload('chat.update')['blocks'] == [block(LIST)]
    client.edit(ts, 'Plain again.')
    data = client.payload('chat.update')
    assert (data['text'], data['blocks']) == ('Plain again.', [])


# --- staging chrome ---

def test_draft_chrome_is_a_section_after_the_rich_text():
    client = _FakeSlackClient()
    client._chrome_by_content = {LIST: FOOTER}
    ts = client.post(LIST).id
    data = client.payload('chat.postMessage')
    assert data['blocks'] == [block(LIST), section(FOOTER)]
    assert data['text'] == f'{WIRE}\n\n{FOOTER}'
    assert read_back(client, ts) == LIST
    assert client._live_chrome(ts) == (FOOTER, False)


def test_finalized_chrome_is_a_context_after_everything():
    client = _FakeSlackClient()
    content = f'{LIST}\n\n![card]({CARD})'
    client._chrome_by_content = {content: FOOTER}
    client._finalized_content = {content}
    ts = client.post(content).id
    assert client.payload('chat.postMessage')['blocks'] == [
        block(LIST),
        IMAGE,
        {'type': 'context', 'elements': [{'type': 'mrkdwn', 'text': FOOTER}]},
    ]
    assert read_back(client, ts) == content
    assert client._live_chrome(ts) == (FOOTER, True)


# --- canonical / sync ---

def test_canonical():
    client = _FakeSlackClient()
    assert client.canonical('* a\n  * b\n\n![card](https://example.com/card.png)') == '- a\n    - b\n\n![card](https://example.com/card.png)'
    assert client.canonical(f'- a\n\n{TABLE}') == f'- a\n\n{TABLE}'
    assert client.canonical('No list: [x.io](http://x.io).') == 'No list: x.io.'


def test_sync_converges_on_other_list_spellings():
    client = _FakeSlackClient()
    loose = '* a\n\n* b\n  * c'
    tight = '- a\n- b\n    - c'
    first = sync(client, Thread(messages=[loose, LIST]))
    assert [a.type for a in first.actions] == [ActionType.POST, ActionType.POST]
    op = first.message_ids[0]
    assert [m.content for m in client.list_messages(op)] == [tight, LIST]
    for content in (loose, tight):
        assert [a.type for a in sync(client, Thread(messages=[content, LIST]), thread_id=op).actions] == [ActionType.SKIP, ActionType.SKIP]
    changed = tight.replace('c', 'd')
    assert [a.type for a in sync(client, Thread(messages=[changed, LIST]), thread_id=op).actions] == [ActionType.EDIT, ActionType.SKIP]


def _sent_as_mrkdwn(messages: list[str]) -> tuple[_FakeSlackClient, str]:
    """``messages`` posted the way thrds sent lists before ``rich_text`` (`rich_lists=False`): literal ``- `` in
    mrkdwn. Returns a client with lists on, over the same stored messages, and the thread's ts."""
    old = _FakeSlackClient(rich_lists=False)
    op = sync(old, Thread(messages=messages)).message_ids[0]
    client = _FakeSlackClient()
    client.messages, client.n = old.messages, old.n
    return client, op


def test_sync_reshapes_a_list_sent_as_mrkdwn():
    """Read-back can't tell a list sent as mrkdwn (literal hyphens in Slack) from a ``rich_text`` one: both are the
    same Markdown. `sync` edits it once into ``rich_text``, then skips it; a message without a list stays."""
    client, op = _sent_as_mrkdwn(['No list.', LIST])
    assert [m.content for m in client.list_messages(op)] == ['No list.', LIST]
    assert [a.type for a in sync(client, Thread(messages=['No list.', LIST]), thread_id=op).actions] == [ActionType.SKIP, ActionType.EDIT]
    assert client.payload('chat.update')['blocks'] == [block(LIST)]
    assert [m.content for m in client.list_messages(op)] == ['No list.', LIST]
    assert [a.type for a in sync(client, Thread(messages=['No list.', LIST]), thread_id=op).actions] == [ActionType.SKIP, ActionType.SKIP]


def test_sync_reshapes_a_list_sent_as_sections_beside_a_table():
    """Before lists, a body with a table went out as ``section`` blocks around the ``table``: still mrkdwn hyphens."""
    content = f'Before:\n- a\n\n{TABLE}\n\nAfter.'
    client, op = _sent_as_mrkdwn(['OP', content])
    assert [b['type'] for b in client.messages[client.list_messages(op)[1].id]['blocks']] == ['section', 'table', 'section']
    assert [a.type for a in sync(client, Thread(messages=['OP', content]), thread_id=op).actions] == [ActionType.SKIP, ActionType.EDIT]
    assert client.payload('chat.update')['blocks'] == [block('Before:\n- a'), TABLE_BLOCK, block('After.')]
    assert [a.type for a in sync(client, Thread(messages=['OP', content]), thread_id=op).actions] == [ActionType.SKIP, ActionType.SKIP]


def test_sync_keeps_a_mrkdwn_list_with_the_switch_off():
    client, op = _sent_as_mrkdwn(['OP', LIST])
    client.rich_lists = False
    assert [a.type for a in sync(client, Thread(messages=['OP', LIST]), thread_id=op).actions] == [ActionType.SKIP, ActionType.SKIP]


def test_linked_summary_bullet_is_markdown():
    from thrds.linked import Section
    assert SlackClient._bullet(Section(title='T', summary='s', body='b'), 'https://e.com/1') == '- **[T](https://e.com/1)** — s'
