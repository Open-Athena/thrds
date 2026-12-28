"""Tests for `SlackClient(raw=)` / `post(raw=)` / `edit(raw=)` passthrough
(``specs/done/raw-mrkdwn-passthrough.md``).

Content that's already Slack mrkdwn (``<url|text>``, ``*bold*``, ``_italic_``,
``:emoji:``) gets mangled by ``to_slack()``'s md→mrkdwn conversion — the
single-``*`` ``*173*`` becomes ``_173_`` because mrkdwn bold reads as md italic.
``raw=True`` bypasses that conversion; the wire ``text`` is byte-identical to
``content``. Resolution precedence: per-call kwarg > client default > False.
"""
from __future__ import annotations

import re

from thrds.core import ActionType, Thread
from thrds.slack import SlackClient


class _FakeSlackClient(SlackClient):
    """SlackClient stubbing `_request` — records the last payload."""
    def __init__(self, **kwargs):
        super().__init__(token='x', channel='C_TARGET', **kwargs)
        self.calls: list[tuple[str, dict]] = []

    def _request(self, endpoint, data=None, method='POST'):
        self.calls.append((endpoint, data))
        if endpoint == 'chat.postMessage':
            return {'ts': '1.000001', 'channel': 'C_TARGET'}
        if endpoint == 'chat.update':
            return {'ts': data.get('ts'), 'channel': data.get('channel')}
        raise NotImplementedError(f'no handler for {endpoint}')


def _wire(client: _FakeSlackClient) -> str:
    """Return the last chat.* payload's `text` field."""
    _endpoint, data = client.calls[-1]
    return data['text']


# `[a](b)` + `*x*` — mrkdwn-hostile string. Under `to_slack`, `[a](b)` becomes
# `<b|a>` and `*x*` becomes `_x_`; raw passes it through byte-identical.
_MRKDWN_HOSTILE = '<https://ex.com|link> *bold*'
_MRKDWN_CONVERTED = '<<https://ex.com|link>|<https://ex.com|link>> _bold_'
# md-flavored input that IS meant to be converted — used to prove `raw=False`
# still runs the conversion when overriding a `raw=True` client default.
_MD_INPUT = '[link](https://ex.com) **bold**'
_MD_CONVERTED = '<https://ex.com|link> *bold*'


# --- baseline: default (raw=False) still converts ---

def test_post_default_still_converts():
    """No client default + no per-call → wire runs through `to_slack`."""
    client = _FakeSlackClient()
    client.post(_MD_INPUT)
    assert _wire(client) == _MD_CONVERTED


def test_edit_default_still_converts():
    """Same for edit — default preserves today's behavior."""
    client = _FakeSlackClient()
    client.edit('1.000001', _MD_INPUT)
    assert _wire(client) == _MD_CONVERTED


# --- per-call raw=True forces verbatim ---

def test_post_raw_true_sends_verbatim():
    """`post(text, raw=True)` → wire text byte-identical to content."""
    client = _FakeSlackClient()
    client.post(_MRKDWN_HOSTILE, raw=True)
    assert _wire(client) == _MRKDWN_HOSTILE


def test_edit_raw_true_sends_verbatim():
    """`edit(id, text, raw=True)` → wire text byte-identical to content."""
    client = _FakeSlackClient()
    client.edit('1.000001', _MRKDWN_HOSTILE, raw=True)
    assert _wire(client) == _MRKDWN_HOSTILE


# --- client-wide default ---

def test_client_default_raw_true_applies_to_post():
    """`SlackClient(raw=True)` + `post(x)` → raw (client default wins)."""
    client = _FakeSlackClient(raw=True)
    client.post(_MRKDWN_HOSTILE)
    assert _wire(client) == _MRKDWN_HOSTILE


def test_client_default_raw_true_applies_to_edit():
    client = _FakeSlackClient(raw=True)
    client.edit('1.000001', _MRKDWN_HOSTILE)
    assert _wire(client) == _MRKDWN_HOSTILE


# --- per-call override wins over client default ---

def test_post_raw_false_overrides_client_raw_true():
    """`SlackClient(raw=True)` + `post(x, raw=False)` → converted (call wins)."""
    client = _FakeSlackClient(raw=True)
    client.post(_MD_INPUT, raw=False)
    assert _wire(client) == _MD_CONVERTED


def test_edit_raw_false_overrides_client_raw_true():
    client = _FakeSlackClient(raw=True)
    client.edit('1.000001', _MD_INPUT, raw=False)
    assert _wire(client) == _MD_CONVERTED


def test_post_raw_true_overrides_client_raw_false():
    """Symmetric: `SlackClient(raw=False)` + `post(x, raw=True)` → raw."""
    client = _FakeSlackClient(raw=False)
    client.post(_MRKDWN_HOSTILE, raw=True)
    assert _wire(client) == _MRKDWN_HOSTILE


# --- raw doesn't disturb other payload fields ---

def test_post_raw_preserves_sender_and_thread_ts():
    """Raw only touches `text`; sender fields, thread_ts, unfurls unchanged."""
    client = _FakeSlackClient(username='bot', icon_url='https://cdn.example/a.png')
    client.post(_MRKDWN_HOSTILE, thread_id='9.99', raw=True)
    _endpoint, data = client.calls[-1]
    assert data['text'] == _MRKDWN_HOSTILE
    assert data['username'] == 'bot'
    assert data['icon_url'] == 'https://cdn.example/a.png'
    assert data['thread_ts'] == '9.99'
    assert data['unfurl_links'] is False   # default suppress_unfurls=True
    assert data['unfurl_media'] is False


def test_edit_raw_preserves_channel_and_ts():
    """Edit payload keeps channel + ts alongside verbatim text."""
    client = _FakeSlackClient(raw=True)
    client.edit('1.000001', _MRKDWN_HOSTILE)
    _endpoint, data = client.calls[-1]
    assert data == {
        'channel': 'C_TARGET',
        'ts': '1.000001',
        'text': _MRKDWN_HOSTILE,
        'unfurl_links': False,
        'unfurl_media': False,
    }


# --- over the 4,000 on `text`, raw goes out as sections too ---

def test_raw_over_the_limit_goes_out_as_sections():
    """Raw skips md→mrkdwn, not the section path: sections carry the wire, `text` is the capped fallback."""
    from thrds.slack import SLACK_MESSAGE_LIMIT, fallback_text
    client = _FakeSlackClient(raw=True)
    rows = [f'{i:02d} *' + 'r' * 66 + '*' for i in range(60)]
    wire = '\n'.join(rows)
    assert len(wire) > SLACK_MESSAGE_LIMIT
    client.post(wire)
    _, data = client.calls[-1]
    assert (data['text'], data['blocks']) == (fallback_text(wire), [
        {'type': 'section', 'text': {'type': 'mrkdwn', 'text': '\n'.join(rows[:41])}},
        {'type': 'section', 'text': {'type': 'mrkdwn', 'text': '\n'.join(rows[41:])}},
    ])


# --- `sync` on a raw client skips its own unchanged messages (`specs/done/crashes-sync-spurious-edits.md`) ---

_SLACK_SYNTAX = re.compile(r'<(?:https?://|mailto:|[@#!])[^<>]*>')


def _as_slack_stores(text: str) -> str:
    """``text`` as Slack stores it: ``&``, ``<`` and ``>`` HTML-escaped, except in its own ``<…>`` link and mention
    syntax and in entities already escaped."""
    def escape(s: str) -> str:
        return re.sub(r'&(?!(?:amp|lt|gt);)', '&amp;', s).replace('<', '&lt;').replace('>', '&gt;')
    out, end = [], 0
    for m in _SLACK_SYNTAX.finditer(text):
        out += [escape(text[end:m.start()]), m.group()]
        end = m.end()
    return ''.join(out + [escape(text[end:])])


class _StoringSlackClient(_FakeSlackClient):
    """Keeps what it posts, as Slack stores it, and reads a thread back."""
    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self._bot_ids = ('U_BOT', None)
        self.messages: dict[str, dict] = {}

    def _request(self, endpoint, data=None, method='POST'):
        if endpoint == 'chat.postMessage':
            self.calls.append((endpoint, data))
            ts = f'1.{len(self.messages) + 1:06d}'
            self.messages[ts] = {'ts': ts, 'user': 'U_BOT', 'text': _as_slack_stores(data['text']), 'thread_ts': data.get('thread_ts', ts)}
            return {'ts': ts, 'channel': 'C_TARGET'}
        if endpoint == 'chat.update':
            self.messages[data['ts']]['text'] = _as_slack_stores(data['text'])
        if endpoint == 'conversations.replies':
            return {'messages': [m for m in self.messages.values() if m['thread_ts'] == data['ts']]}
        return super()._request(endpoint, data, method)


# nj-crashes' daily: wire mrkdwn (bold, links), a quote already escaped (`&gt;`), one not (`>`), and a bare `&`.
CRASH = [
    '*Mon Dec 21 2026 3:02AM (<https://ex.com/c/14979|14979>)*: <https://ex.com/p|Pennsauken Twsp> (<https://ex.com/cc|Camden County>): 1 pedestrian deceased',
    'Previous versions:',
    'Updated (20261222):\n&gt; *Sat Feb 21 2026 2:17AM (<https://ex.com/c/14425|14425>)*: <https://ex.com/w|Westampton Twsp> & Lumberton',
    'Added (20260223):\n> _Sat Feb 21 2026_: 1 driver injured',
]


def test_sync_raw_skips_its_own_unchanged_messages():
    """A raw body reads back as Markdown (`_message_markdown`), so `canonical` compares in that form: re-syncing the
    same wire mrkdwn plans no edits, and a real change edits only its message, verbatim."""
    client = _StoringSlackClient(raw=True)
    first = client.sync(Thread(messages=CRASH), pace=0)
    assert [a.type for a in first.actions] == [ActionType.POST] * 4
    op = first.message_ids[0]
    assert [m.content for m in client.list_messages(op)] == [client.canonical(c) for c in CRASH] == [
        '**Mon Dec 21 2026 3:02AM ([14979](https://ex.com/c/14979))**: [Pennsauken Twsp](https://ex.com/p) ([Camden County](https://ex.com/cc)): 1 pedestrian deceased',
        'Previous versions:',
        'Updated (20261222):\n> **Sat Feb 21 2026 2:17AM ([14425](https://ex.com/c/14425))**: [Westampton Twsp](https://ex.com/w) & Lumberton',
        'Added (20260223):\n> *Sat Feb 21 2026*: 1 driver injured',
    ]
    again = client.sync(Thread(messages=CRASH), thread_ts=op, pace=0)
    assert [a.type for a in again.actions] == [ActionType.SKIP] * 4
    changed = [*CRASH[:3], CRASH[3].replace('injured', 'deceased')]
    edit = client.sync(Thread(messages=changed), thread_ts=op, pace=0)
    assert [a.type for a in edit.actions] == [ActionType.SKIP] * 3 + [ActionType.EDIT]
    assert client.calls[-1] == ('chat.update', {
        'channel': 'C_TARGET',
        'ts': '1.000004',
        'text': changed[3],
        'unfurl_links': False,
        'unfurl_media': False,
    })
