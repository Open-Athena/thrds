"""A Slack workspace in memory: channels of messages, behind enough of the Web API for session verbs (`init`, `adopt`,
`push`, `pull`, `archive`, `thread`, `promote`, `watch`) to run end to end through a real `SlackClient`.

Messages are stored as Slack stores them for these shapes: the ``text`` (and ``blocks``, ``metadata``) as sent, a
``user``, a ``thread_ts`` on replies, and ``reactions``. Reads compute what Slack adds (a parent's ``thread_ts`` and
``reply_count``). `calls` records every write, so tests can assert exactly which messages a verb touched.
"""
from __future__ import annotations

from copy import deepcopy

from thrds.slack import SlackApiError, SlackClient

ME = 'U0ME'
SELF_DM = 'D0SELF'

NEEDS = {'conversations.open': 'im:write', 'users.conversations': 'im:read', 'reactions.add': 'reactions:write', 'reactions.remove': 'reactions:write'}

WRITES = {
    'chat.postMessage', 'chat.update', 'chat.delete', 'conversations.open', 'conversations.create',
    'conversations.archive', 'reactions.add', 'reactions.remove',
}


class FakeWorkspace(SlackClient):
    def __init__(self, *, token: str = 'xoxp-fake', channel: str = '', user: str = ME, bot_id: str | None = None):
        super().__init__(token=token, channel=channel)
        self._bot_ids = (user, bot_id)
        self.user = user
        # The token's scopes, where a test cares: `None` grants every one.
        self.scopes: set[str] | None = None
        self.channels: dict[str, dict[str, dict]] = {SELF_DM: {}}
        self.names = {'U0PAT': 'pat'}
        self.profiles: dict[str, dict] = {}  # user id → `users.info`'s `profile` (display and real names)
        self.calls: list[tuple[str, dict]] = []
        self.archived: set[str] = set()
        self.n = 0

    def add(self, channel: str, text: str, *, user: str = ME, thread_ts: str | None = None) -> str:
        """A message posted by hand (no blocks, no metadata), as the composer would leave plain text."""
        self.n += 1
        ts = f'{1000 + self.n}.000100'
        msg = {'ts': ts, 'user': user, 'text': text}
        if thread_ts is not None:
            msg['thread_ts'] = thread_ts
        self.channels.setdefault(channel, {})[ts] = msg
        return ts

    def react(self, channel: str, ts: str, name: str, *, user: str = ME) -> None:
        """``user`` reacts to message ``ts`` with ``name``, as tapping it in Slack does."""
        reactions = self.channels[channel][ts].setdefault('reactions', [])
        r = next((r for r in reactions if r['name'] == name), None)
        if r is None:
            r = {'name': name, 'users': [], 'count': 0}
            reactions.append(r)
        if user not in r['users']:
            r['users'].append(user)
            r['count'] += 1

    def unreact(self, channel: str, ts: str, name: str, *, user: str = ME) -> None:
        msg = self.channels[channel][ts]
        for r in msg.get('reactions', []):
            if r['name'] == name and user in r['users']:
                r['users'].remove(user)
                r['count'] -= 1
        msg['reactions'] = [r for r in msg.get('reactions', []) if r['count']]

    def writes(self) -> list[tuple[str, str | None]]:
        """Each write as ``(endpoint, ts)``: which messages a verb touched, in order."""
        return [(e, d.get('ts', d.get('timestamp'))) for e, d in self.calls if e in WRITES]

    def texts(self, channel: str, root: str) -> list[str]:
        return [m['text'] for m in self._thread(channel, root)]

    def _thread(self, channel: str, root: str) -> list[dict]:
        msgs = self.channels.get(channel, {})
        return sorted(
            (m for ts, m in msgs.items() if ts == root or m.get('thread_ts') == root),
            key=lambda m: float(m['ts']),
        )

    def _read(self, channel: str, m: dict) -> dict:
        out = deepcopy(m)
        replies = [r for r in self.channels[channel].values() if r.get('thread_ts') == m['ts'] and r['ts'] != m['ts']]
        if replies:
            out.update(thread_ts=m['ts'], reply_count=len(replies))
        return out

    def _request(self, endpoint, data=None, method='POST', **kw):
        data = data or {}
        if endpoint in WRITES:
            self.calls.append((endpoint, data))
        if endpoint == 'auth.test':
            return {'user_id': self.user, 'url': 'https://ex.slack.com/', **({'user': self.names[self.user]} if self.user in self.names else {})}
        if (need := NEEDS.get(endpoint)) is not None and self.scopes is not None and need not in self.scopes:
            raise SlackApiError(endpoint, 'missing_scope')
        if endpoint == 'conversations.open':
            return {'channel': {'id': SELF_DM}}
        if endpoint == 'users.conversations':
            # Two pages, the self-DM on the second.
            if data.get('cursor') is None:
                return {'channels': [{'id': 'D0PAT', 'user': 'U0PAT'}], 'response_metadata': {'next_cursor': 'p2'}}
            return {'channels': [{'id': SELF_DM, 'user': self.user}]}
        if endpoint == 'users.info':
            if data['user'] not in self.names:
                raise SlackApiError(endpoint, 'user_not_found')
            return {'user': {'id': data['user'], 'name': self.names[data['user']], 'profile': self.profiles.get(data['user'], {})}}
        if endpoint == 'chat.getPermalink':
            # Slack's link to a reply names its thread too.
            ts = data['message_ts']
            parent = self.channels.get(data['channel'], {}).get(ts, {}).get('thread_ts', ts)
            query = f"?thread_ts={parent}&cid={data['channel']}" if parent != ts else ''
            return {'permalink': f"https://ex.slack.com/archives/{data['channel']}/p{ts.replace('.', '')}{query}"}
        ch = self.channels.setdefault(data.get('channel', ''), {})
        if endpoint == 'conversations.history':
            top = [m for m in ch.values() if m.get('thread_ts', m['ts']) == m['ts']]
            return {'messages': [self._read(data['channel'], m) for m in sorted(top, key=lambda m: -float(m['ts']))]}
        if endpoint == 'conversations.replies':
            ts = data['ts']
            if ts not in ch:
                return {'messages': []}
            if ch[ts].get('thread_ts', ts) != ts:
                return {'messages': [deepcopy(ch[ts])]}
            return {'messages': [self._read(data['channel'], m) for m in self._thread(data['channel'], ts)]}
        if endpoint == 'chat.postMessage':
            self.n += 1
            ts = f'{1000 + self.n}.000100'
            msg = {'ts': ts, 'user': self.user, 'text': data['text']}
            for k in ('blocks', 'metadata', 'thread_ts'):
                if k in data:
                    msg[k] = deepcopy(data[k])
            ch[ts] = msg
            return {'ts': ts, 'channel': data['channel'], 'message': deepcopy(msg)}
        if endpoint == 'chat.update':
            msg = ch[data['ts']]
            msg['text'] = data['text']
            if data.get('blocks'):
                msg['blocks'] = deepcopy(data['blocks'])
            else:
                msg.pop('blocks', None)
            if 'metadata' in data:
                msg['metadata'] = deepcopy(data['metadata'])
            return {'ts': data['ts'], 'channel': data['channel']}
        if endpoint == 'chat.delete':
            del ch[data['ts']]
            return {'ts': data['ts'], 'channel': data['channel']}
        if endpoint == 'reactions.add':
            self.react(data['channel'], data['timestamp'], data['name'], user=self.user)
            return {}
        if endpoint == 'reactions.remove':
            self.unreact(data['channel'], data['timestamp'], data['name'], user=self.user)
            return {}
        if endpoint == 'conversations.archive':
            self.archived.add(data['channel'])
            return {}
        raise NotImplementedError(endpoint)


class Member(FakeWorkspace):
    """Another member's token on ``ws`` (e.g. the app bot): the same channels and clock, writing as ``user``."""

    def __init__(self, ws: FakeWorkspace, user: str, *, token: str = 'xoxb-fake', bot_id: str | None = None):
        super().__init__(token=token, user=user, bot_id=bot_id)
        self.ws = ws

    def _request(self, endpoint, data=None, method='POST', **kw):
        if (need := NEEDS.get(endpoint)) is not None and self.scopes is not None and need not in self.scopes:
            raise SlackApiError(endpoint, 'missing_scope')
        saved, self.ws.user = self.ws.user, self.user
        try:
            return self.ws._request(endpoint, data, method, **kw)
        finally:
            self.ws.user = saved
