"""Markdown tables through `SlackClient` (`specs/done/slack-tables.md`): `post` / `edit` lift them into ``table`` blocks,
`_message_markdown` reads them back, and `core.sync` converges on `SlackClient.canonical`.

Read-back shapes come from the Phase 0 probe records in ``tests/fixtures/slack-table/``: what Slack stored for each
probe message (`conversations.history`), ids replaced by placeholders.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from thrds.core import ActionType, Thread, sync
from thrds.slack import SlackClient
from thrds.tableblock import EMPTY_CELL

FIXTURES = Path(__file__).parent / 'fixtures' / 'slack-table'
CARD = 'https://example.com/card.png'
FOOTER = '→ <#C0T>'


def raw(text: str) -> dict:
    return {'type': 'raw_text', 'text': text}


def head(s: str) -> dict:
    return {'type': 'rich_text', 'elements': [{'type': 'rich_text_section', 'elements': [{'type': 'text', 'text': s, 'style': {'bold': True}}]}]}


def section(text: str) -> dict:
    return {'type': 'section', 'text': {'type': 'mrkdwn', 'text': text}}


WRAP3 = [{'is_wrapped': True}] * 3
TABLE = '| Work | Owner | Issue |\n| --- | --- | --- |\n| Validate 10k envs | Amy | #1 |'
TABLE_BLOCK = {
    'type': 'table',
    'rows': [[head('Work'), head('Owner'), head('Issue')], [raw('Validate 10k envs'), raw('Amy'), raw('#1')]],
    'column_settings': WRAP3,
}


class _FakeSlackClient(SlackClient):
    """Records payloads, and stores messages the way Slack does for block messages: blocks as sent, plus a
    ``block_id`` each (sections also gain ``verbatim``)."""
    def __init__(self, **kwargs):
        super().__init__(token='xoxb-x', channel='C1', **kwargs)
        self._bot_ids = ('U_BOT', None)
        self.calls: list[tuple[str, dict]] = []
        self.messages: dict[str, dict] = {}
        self.n = 0

    @staticmethod
    def _stored(data: dict) -> list[dict]:
        out = []
        for i, b in enumerate(data.get('blocks') or []):
            b = {**b, 'block_id': f'b{i}'}
            if b['type'] == 'section':
                b['text'] = {**b['text'], 'verbatim': False}
            out.append(b)
        return out

    def _request(self, endpoint, data=None, method='POST'):
        self.calls.append((endpoint, data))
        if endpoint == 'chat.postMessage':
            self.n += 1
            ts = f'1.{self.n:06d}'
            self.messages[ts] = {'ts': ts, 'user': 'U_BOT', 'text': data['text'], 'blocks': self._stored(data), 'thread_ts': data.get('thread_ts', ts)}
            return {'ts': ts, 'channel': 'C1'}
        if endpoint == 'chat.update':
            self.messages[data['ts']].update(text=data['text'], blocks=self._stored(data))
            return {'ts': data['ts'], 'channel': 'C1'}
        if endpoint == 'conversations.replies':
            return {'messages': [m for m in self.messages.values() if m['thread_ts'] == data['ts']]}
        raise NotImplementedError(endpoint)

    def payload(self, endpoint: str) -> dict:
        got, data = self.calls[-1]
        assert got == endpoint
        return data

    def endpoints(self) -> list[str]:
        return [e for e, _ in self.calls]


def _stored(name: str) -> dict:
    [path] = FIXTURES.glob(f'{name}-*.json')
    return json.loads(path.read_text())['steps'][0]['stored']


# --- post / edit ---

def test_post_lifts_a_table_between_sections():
    client = _FakeSlackClient()
    client.post(f'Intro **bold**:\n\n{TABLE}\n\nAfter.\n\n![card]({CARD})')
    data = client.payload('chat.postMessage')
    assert data['blocks'] == [
        section('Intro *bold*:'),
        TABLE_BLOCK,
        section('After.'),
        {'type': 'image', 'image_url': CARD, 'alt_text': 'card'},
    ]
    assert data['text'] == f'Intro *bold*:\n\n{TABLE}\n\nAfter.'


def test_post_table_only():
    client = _FakeSlackClient()
    client.post(TABLE)
    data = client.payload('chat.postMessage')
    assert (data['text'], data['blocks']) == (TABLE, [TABLE_BLOCK])


def test_post_style_comment_and_client_default():
    client = _FakeSlackClient(table_wrap=False)
    client.post(f'<!-- table: wrap=1 -->\n{TABLE}\n\n{TABLE}')
    data = client.payload('chat.postMessage')
    assert [b.get('column_settings') for b in data['blocks']] == [[{'is_wrapped': True}], None]
    assert data['text'] == f'{TABLE}\n\n{TABLE}'
    client.post(TABLE, table_wrap=True)
    assert client.payload('chat.postMessage')['blocks'][0]['column_settings'] == WRAP3


def test_post_raw_does_not_lift():
    client = _FakeSlackClient()
    client.post(TABLE, raw=True)
    data = client.payload('chat.postMessage')
    assert (data['text'], 'blocks' in data) == (TABLE, False)


def test_post_names_the_table_over_a_limit():
    client = _FakeSlackClient()
    big = '| h |\n| --- |\n' + '\n'.join(['| x |'] * 100)
    with pytest.raises(ValueError) as e:
        client.post(f'{TABLE}\n\n{big}')
    assert str(e.value) == "Table 2 has 101 rows, over Slack's 100 per table"
    assert client.calls == []


def test_edit_lifts_and_then_clears_a_table():
    client = _FakeSlackClient()
    ts = client.post('Plain.').id
    client.edit(ts, f'Now with:\n\n{TABLE}')
    assert client.payload('chat.update')['blocks'] == [section('Now with:'), TABLE_BLOCK]
    client.edit(ts, 'Now without.')
    data = client.payload('chat.update')
    assert (data['text'], data['blocks']) == ('Now without.', [])


# --- staging chrome ---

def test_draft_chrome_folds_into_the_last_section():
    client = _FakeSlackClient()
    content = f'{TABLE}\n\nAfter.'
    client._chrome_by_content = {content: FOOTER}
    client.post(content)
    data = client.payload('chat.postMessage')
    assert data['blocks'] == [TABLE_BLOCK, section(f'After.\n\n{FOOTER}')]
    assert data['text'] == f'{TABLE}\n\nAfter.\n\n{FOOTER}'
    assert SlackClient._message_markdown(data) == content


def test_draft_chrome_after_a_closing_table_is_its_own_section():
    client = _FakeSlackClient()
    content = f'Before.\n\n{TABLE}'
    client._chrome_by_content = {content: FOOTER}
    client.post(content)
    data = client.payload('chat.postMessage')
    assert data['blocks'] == [section('Before.'), TABLE_BLOCK, section(FOOTER)]
    assert SlackClient._message_markdown(data) == content


def test_finalized_chrome_is_a_context_after_everything():
    client = _FakeSlackClient()
    content = f'{TABLE}\n\n![card]({CARD})'
    client._chrome_by_content = {content: FOOTER}
    client._finalized_content = {content}
    client.post(content)
    assert client.payload('chat.postMessage')['blocks'] == [
        TABLE_BLOCK,
        {'type': 'image', 'image_url': CARD, 'alt_text': 'card'},
        {'type': 'context', 'elements': [{'type': 'mrkdwn', 'text': FOOTER}]},
    ]


# --- read-back of recorded shapes ---

def test_read_back_ours():
    # P01: `[section, table, section]`, `raw_text` cells, no `column_settings`.
    assert SlackClient._message_markdown(_stored('p01')).split('\n') == [
        '**P01 placement**: a paragraph before the table.',
        '',
        '<!-- table: nowrap -->',
        '| Work | Owner | Issue |',
        '| --- | --- | --- |',
        '| Validate 10k envs | Amy | #1 |',
        '| Port the probe | Bo | #2 |',
        '',
        'A paragraph after the table.',
    ]
    assert SlackClient._message_markdown(_stored('p01'), table_wrap=False).split('\n')[2] == '| Work | Owner | Issue |'


def test_read_back_rich_cells():
    assert SlackClient._message_markdown(_stored('p06')).split('\n')[5:] == [
        '| bold | **bold** |',
        '| italic | *italic* |',
        '| strike | ~~strike~~ |',
        '| code | `code` |',
        '| link | [#1](https://example.com/1) |',
        '| bare link | https://example.com/2 |',
        '| mention | <@U0000000001> |',
        '| emoji | 🎉 |',
        '| mixed | Validate **10k** envs |',
        '| bold+italic | ***both*** |',
    ]


def test_read_back_raw_text_is_literal():
    assert SlackClient._message_markdown(_stored('p13')).split('\n')[5:] == [
        '| mrkdwn bold | \\*not bold\\* |',
        '| md bold | \\*\\*not bold\\*\\* |',
        '| pipe | a\\|b |',
        '| mention | \\<@U0000000001> |',
        '| entities | &amp; & < > |',
        '| emoji | \\:tada\\: |',
        '| newline | line1<br>line2 |',
        '| url | https\\://example.com/3 |',
    ]


def test_read_back_foreign_markdown_block():
    # P11: a `markdown` block, stored as `[rich_text, table, rich_text]` with `rich_text` cells (each with its own
    # `block_id`) and spelled-out `align`s.
    assert SlackClient._message_markdown(_stored('p11')).split('\n') == [
        '**P11** a `markdown` block holding a table.',
        '',
        '<!-- table: nowrap -->',
        '| Work | Owner | Issue |',
        '| :--- | :---: | ---: |',
        '| Validate **10k** envs | Amy | [#1](https://example.com/1) |',
        '| Port the probe | Bo | #2 |',
        '',
        'After the table.',
    ]


def test_read_back_bold_header_and_empty_cells():
    assert SlackClient._message_markdown(_stored('p05')).split('\n')[3] == '| Work | Owner | Issue |'
    assert SlackClient._message_markdown(_stored('p14b')).split('\n')[3:] == ['| A | B |', '| --- | --- |', '|  | x |', '|  | y |']


def test_read_back_wrapping():
    md = SlackClient._message_markdown(_stored('p12b')).split('\n')
    assert [md[2], md[4], md[9], md[11]] == [
        '<!-- table: wrap=1 -->',
        '| --- | --- | :---: | ---: |',
        '<!-- table: nowrap -->',
        '| --- | --- | --- | --- |',
    ]


# --- round trip and sync ---

PADDED = '''Plan:

| Work              | Owner |
|:------------------|-------|
| Validate **10k**  | Amy
| `a\\|b` :tada:    |       |

Done.'''

CANONICAL = '''Plan:

| Work | Owner |
| :--- | --- |
| Validate **10k** | Amy |
| `a\\|b` 🎉 |  |

Done.'''


def test_canonical():
    client = _FakeSlackClient()
    assert client.canonical(PADDED) == CANONICAL
    assert client.canonical(f'{PADDED}\n\n![card]({CARD})') == f'{CANONICAL}\n\n![card]({CARD})'
    # Raw lifts no table: its text reads back as sent, but for the emoji Slack decodes.
    assert _FakeSlackClient(raw=True).canonical(PADDED) == PADDED.replace(':tada:', '🎉')


def test_canonical_links():
    """Links Slack would have made itself read back as their text, so a doc that spells one out converges too; in a
    table cell the round trip through the block does the same."""
    client = _FakeSlackClient()
    src = 'See [x.io](http://x.io) or <https://x.io/a>.\n\n| A |\n| --- |\n| [a@b.co](mailto:a@b.co) |'
    assert client.canonical(src) == 'See x.io or https://x.io/a.\n\n| A |\n| --- |\n| a@b.co |'
    assert client.canonical('See [x.io](http://x.io).') == 'See x.io.'


PULLED_EMOJI = [
    '![:org:](emoji-org.png) Title 🧵',
    'A reply (![:github:](emoji-github.png) [repo](https://github.com/a/b)).',
    '- item ![:org:](emoji-org.png)',
]


def test_sync_converges_on_a_pulled_custom_emoji():
    """`pull` writes a workspace emoji as an image (``![:name:](emoji-name.png)``, `substitute_custom_emoji`), which goes
    out as ``:name:`` and reads back so: a message holding one is unchanged, not re-edited every sync."""
    client = _FakeSlackClient()
    assert [client.canonical(c) for c in PULLED_EMOJI] == [
        ':org: Title 🧵',
        'A reply (:github: [repo](https://github.com/a/b)).',
        '- item :org:',
    ]
    op = sync(client, Thread(messages=PULLED_EMOJI)).message_ids[0]
    assert [m.content for m in client.list_messages(op)] == [client.canonical(c) for c in PULLED_EMOJI]
    again = sync(client, Thread(messages=PULLED_EMOJI), thread_id=op)
    assert [a.type for a in again.actions] == [ActionType.SKIP, ActionType.SKIP, ActionType.SKIP]


def test_post_reads_back_canonical():
    client = _FakeSlackClient()
    msg = client.post(PADDED)
    [m] = client.list_messages(msg.id)
    assert m.content == CANONICAL
    assert client.messages[msg.id]['blocks'][1]['rows'][2] == [
        {'type': 'rich_text', 'elements': [{'type': 'rich_text_section', 'elements': [
            {'type': 'text', 'text': 'a|b', 'style': {'code': True}},
            {'type': 'text', 'text': ' '},
            {'type': 'emoji', 'name': 'tada'},
        ]}]},
        EMPTY_CELL,
    ]


def test_sync_converges_on_a_padded_table():
    client = _FakeSlackClient()
    first = sync(client, Thread(messages=[PADDED, f'Reply:\n\n{TABLE}']))
    assert [a.type for a in first.actions] == [ActionType.POST, ActionType.POST]
    op = first.message_ids[0]
    again = sync(client, Thread(messages=[PADDED, f'Reply:\n\n{TABLE}']), thread_id=op)
    assert [a.type for a in again.actions] == [ActionType.SKIP, ActionType.SKIP]
    # Pulled content (canonical) is a no-op too, and a real change edits once.
    assert [a.type for a in sync(client, Thread(messages=[CANONICAL, f'Reply:\n\n{TABLE}']), thread_id=op).actions] == [ActionType.SKIP, ActionType.SKIP]
    changed = PADDED.replace('Amy', 'Bo')
    assert [a.type for a in sync(client, Thread(messages=[changed, f'Reply:\n\n{TABLE}']), thread_id=op).actions] == [ActionType.EDIT, ActionType.SKIP]
    assert [a.type for a in sync(client, Thread(messages=[changed, f'Reply:\n\n{TABLE}']), thread_id=op).actions] == [ActionType.SKIP, ActionType.SKIP]
