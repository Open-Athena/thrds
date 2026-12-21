#!/usr/bin/env python3
"""Live probes for `specs/done/slack-rich-text-lists.md`: post messages with Markdown lists through `SlackClient` to the token
owner's self-DM, read each back, and record the request, the response and the stored message as `<name>.json` beside
this script.

    probe.py ENV [NAME...]          # post the named probes (default: all)
    probe.py capture ENV TS NAME    # record a message posted by hand (e.g. from Slack's composer) as NAME
    probe.py clean ENV              # delete the messages the recorded probes posted

ENV names the env var holding a user token (``xoxp-``); its value is never printed. The records are scrubbed before
they're committed: workspace, user, bot, app and channel ids replaced with placeholders.
"""
import json
import os
import re
import sys
from pathlib import Path

from thrds.slack import SlackClient

OUT = Path(__file__).parent

NESTED = '''Plan:
- **one**, with [a link](https://example.com/a?b=1&c=2) and `code`
    - two :tada:
        - three
    - two b
- four

1. first
2. second
    - nested under second
3. third

> a quote with **bold**

```python
print("hi")
```

| Owner | Task |
| --- | --- |
| Amy | ship it |

After.'''

PROBES = {
    # Every shape at once: nesting, an ordered list continued past a nested one (`offset: 2` on "third"), a quote, a
    # fence with a language and a table between `rich_text` blocks.
    'l01-nested': NESTED,
    'l02-offset': '3. three\n4. four',
    # A message whose only block is `rich_text`: does Slack still show Edit on it?
    'l03-rich-only': '- just\n- a list',
}

# The same continuation without `offset`, as Slack's own `markdown` translation stores it: sent as raw blocks, to see
# whether clients number it 3 (counting on) or 1.
NO_OFFSET = {
    'type': 'rich_text',
    'elements': [
        {'type': 'rich_text_list', 'style': 'ordered', 'elements': [
            {'type': 'rich_text_section', 'elements': [{'type': 'text', 'text': 'first'}]},
            {'type': 'rich_text_section', 'elements': [{'type': 'text', 'text': 'second'}]},
        ]},
        {'type': 'rich_text_list', 'style': 'bullet', 'indent': 1, 'elements': [
            {'type': 'rich_text_section', 'elements': [{'type': 'text', 'text': 'nested'}]},
        ]},
        {'type': 'rich_text_list', 'style': 'ordered', 'elements': [
            {'type': 'rich_text_section', 'elements': [{'type': 'text', 'text': 'third, sent without offset'}]},
        ]},
    ],
}


def client(env: str) -> SlackClient:
    token = os.environ[env]
    if not token.startswith('xoxp-'):
        sys.exit(f'{env} is not a user token (xoxp-…)')
    c = SlackClient(token=token, channel='')
    c.channel = c.self_dm()
    return c


def stored(c: SlackClient, ts: str) -> dict:
    [m] = c._request('conversations.history', {'channel': c.channel, 'latest': ts, 'oldest': ts, 'inclusive': True, 'limit': 1}, method='GET')['messages']
    return m


ID_KEYS = {'team', 'user', 'app_id', 'bot_id', 'channel', 'user_team', 'source_team', 'context_team_id', 'parent_user_id'}
ID = re.compile(r'\b[ABCDFGTUW][A-Z0-9]{8,}\b')


def scrub(obj: object) -> str:
    """``obj`` as JSON, with the workspace's ids (under `ID_KEYS`, wherever they recur) replaced by placeholders:
    ``U0ID1``, ``D0ID2``, … by first letter and order of appearance. Exits, writing nothing, if an id-shaped string is
    left (one under another key)."""
    ids: dict[str, str] = {}

    def collect(o: object) -> None:
        if isinstance(o, dict):
            for k, v in o.items():
                if k in ID_KEYS and isinstance(v, str) and v and v not in ids:
                    ids[v] = f'{v[0]}0ID{len(ids) + 1}'
                collect(v)
        elif isinstance(o, list):
            for v in o:
                collect(v)

    collect(obj)
    text = json.dumps(obj, indent=2, ensure_ascii=False)
    for real, placeholder in sorted(ids.items(), key=lambda kv: -len(kv[0])):
        text = text.replace(real, placeholder)
    if left := sorted({m for m in ID.findall(text) if '0ID' not in m}):
        sys.exit(f'{len(left)} id-shaped string(s) left unscrubbed (not printed); add their keys to ID_KEYS')
    return text


def record(name: str, steps: list[dict]) -> None:
    (OUT / f'{name}.json').write_text(scrub({'name': name, 'steps': steps}) + '\n')
    print(f'wrote {name}.json', file=sys.stderr)


def post(c: SlackClient, name: str, content: str) -> None:
    calls: list[tuple[str, dict]] = []
    request = c._request

    def spy(endpoint, data=None, method='POST', **kw):
        result = request(endpoint, data, method, **kw)
        if endpoint in ('chat.postMessage', 'chat.update'):
            calls.append((endpoint, {'request': data, 'response': {k: result.get(k) for k in ('ok', 'ts', 'channel')}}))
        return result

    c._request = spy
    try:
        ts = c.post(content).id
    finally:
        c._request = request
    m = stored(c, ts)
    # Read back against what `sync` converges on (`:tada:` → 🎉, say), which is the input itself in the local dialect.
    back, want = SlackClient._message_markdown(m), c.canonical(content)
    record(name, [{'method': e, **d, 'stored': m, 'read_back_equal': back == want} for e, d in calls])
    print(f'{name}: ts {ts}, read back {"equal" if back == want else "DIFFERENT"}', file=sys.stderr)


def main(argv: list[str]) -> None:
    if argv[:1] == ['capture']:
        _, env, ts, name = argv
        c = client(env)
        record(name, [{'method': 'capture', 'stored': stored(c, ts)}])
        return
    if argv[:1] == ['clean']:
        c = client(argv[1])
        for path in sorted(OUT.glob('l*.json')):
            for step in json.loads(path.read_text())['steps']:
                ts = (step.get('response') or {}).get('ts')
                if ts:
                    c._request('chat.delete', {'channel': c.channel, 'ts': ts})
                    print(f'deleted {path.stem} {ts}', file=sys.stderr)
        return
    env, *names = argv
    c = client(env)
    for name in names or [*PROBES, 'l04-no-offset']:
        if name == 'l04-no-offset':
            data = {'channel': c.channel, 'text': 'first, second, nested, third', 'blocks': [NO_OFFSET]}
            result = c._request('chat.postMessage', data)
            record(name, [{'method': 'chat.postMessage', 'request': data, 'response': {k: result.get(k) for k in ('ok', 'ts', 'channel')}, 'stored': stored(c, result['ts'])}])
        else:
            post(c, name, PROBES[name])


if __name__ == '__main__':
    main(sys.argv[1:])
