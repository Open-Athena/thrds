#!/usr/bin/env python3
"""Phase 0 probes for `specs/done/slack-tables.md`: post Block Kit tables to a DM, read each message back, and record the
request, the response and the stored message as `<name>.json` beside this script.

    probe.py ENV CHANNEL [NAME...]   # post the named probes (default: all but p17-bot)
    probe.py reread ENV NAME...      # read recorded messages again; are their block ids stable?

ENV names the env var holding the token (its value is never printed). CHANNEL is a user id (the token's DM with that
user) or a channel id. The committed records were scrubbed afterwards: workspace, user, bot, app and channel ids
replaced with placeholders, `bot_profile` dropped, and `token` (user / bot) recorded in place of ENV.
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

OUT = Path(__file__).parent
ME = os.environ.get('SLACK_PROBE_MENTION', 'U0000000001')  # the user that P06 and P13 mention

JSON_METHODS = {'chat.postMessage', 'chat.update', 'chat.delete', 'conversations.open'}


def api(env: str, method: str, params: dict | None = None) -> tuple[dict, str | None]:
    token = os.environ[env]
    params = params or {}
    if method in JSON_METHODS:
        data = json.dumps(params).encode()
        ctype = 'application/json; charset=utf-8'
    else:
        data = urllib.parse.urlencode(params).encode()
        ctype = 'application/x-www-form-urlencoded'
    req = urllib.request.Request(
        f'https://slack.com/api/{method}',
        data=data,
        headers={'Authorization': f'Bearer {token}', 'Content-Type': ctype},
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r), r.headers.get('x-oauth-scopes')


def raw(t):
    return {'type': 'raw_text', 'text': t}


def txt(t, **style):
    e = {'type': 'text', 'text': t}
    if style:
        e['style'] = style
    return e


def rich(*elements):
    return {'type': 'rich_text', 'elements': [{'type': 'rich_text_section', 'elements': list(elements)}]}


def table(rows, **kw):
    return {'type': 'table', **kw, 'rows': rows}


def sec(t):
    return {'type': 'section', 'text': {'type': 'mrkdwn', 'text': t}}


def ctx(t):
    return {'type': 'context', 'elements': [{'type': 'mrkdwn', 'text': t}]}


def md(t):
    return {'type': 'markdown', 'text': t}


T3 = [
    [raw('Work'), raw('Owner'), raw('Issue')],
    [raw('Validate 10k envs'), raw('Amy'), raw('#1')],
    [raw('Port the probe'), raw('Bo'), raw('#2')],
]
T2 = [[raw('Key'), raw('Value')], [raw('a'), raw('1')]]
LONG = 'A long cell that should wrap when is_wrapped is set, and scroll horizontally when it is not. ' * 2


def big(rows, cols, width, ch='x'):
    return [[raw(f'{r:03d}{c:02d}' + ch * (width - 5)) for c in range(cols)] for r in range(rows)]


PROBES = {
    'p01-placement': [{'text': 'P01 placement', 'blocks': [sec('*P01 placement*: a paragraph before the table.'), table(T3), sec('A paragraph after the table.')]}],
    'p02-two-tables': [{'text': 'P02 two tables', 'blocks': [sec('*P02* two tables in one message.'), table(T3), sec('Between the tables.'), table(T2), sec('After both.')]}],
    'p03-update': [
        {'text': 'P03 plain; chat.update adds a table', 'blocks': [sec('*P03* plain; `chat.update` adds a table.')]},
        {'text': 'P03 table added', 'blocks': [sec('*P03* table added by `chat.update`.'), table(T3), sec('After.')]},
        {'text': 'P03 table changed', 'blocks': [sec('*P03* table changed by `chat.update`.'), table([T3[0], [raw('Validate 20k envs'), raw('Amy'), raw('#1')], T3[2]], column_settings=[None, None, {'align': 'right'}]), sec('After.')]},
        {'text': 'P03 table removed (blocks: [])', 'blocks': []},
    ],
    'p05-header-bold': [{'text': 'P05 bold header cells', 'blocks': [sec('*P05* header cells sent as bold `rich_text` (compare P01).'), table([[rich(txt(c['text'], bold=True)) for c in T3[0]], *T3[1:]])]}],
    'p06-rich-cells': [{'text': 'P06 rich_text cells', 'blocks': [sec('*P06* `rich_text` cells.'), table([
        [raw('Style'), raw('Cell')],
        [raw('bold'), rich(txt('bold', bold=True))],
        [raw('italic'), rich(txt('italic', italic=True))],
        [raw('strike'), rich(txt('strike', strike=True))],
        [raw('code'), rich(txt('code', code=True))],
        [raw('link'), rich({'type': 'link', 'url': 'https://example.com/1', 'text': '#1'})],
        [raw('bare link'), rich({'type': 'link', 'url': 'https://example.com/2'})],
        [raw('mention'), rich({'type': 'user', 'user_id': ME})],
        [raw('emoji'), rich({'type': 'emoji', 'name': 'tada'})],
        [raw('mixed'), rich(txt('Validate '), txt('10k', bold=True), txt(' envs'))],
        [raw('bold+italic'), rich(txt('both', bold=True, italic=True))],
    ])]}],
    'p07a-raw-number': [{'text': 'P07a raw_number (number)', 'blocks': [sec('*P07a* `raw_number` cells with a `number` field.'), table([
        [raw('Name'), raw('raw_text'), raw('raw_number')],
        [raw('a'), raw('1234.5'), {'type': 'raw_number', 'number': 1234.5}],
        [raw('b'), raw('7'), {'type': 'raw_number', 'number': 7}],
    ])]}],
    'p07b-raw-number': [{'text': 'P07b raw_number (text)', 'blocks': [sec('*P07b* `raw_number` cells with a `text` field.'), table([
        [raw('Name'), raw('raw_text'), raw('raw_number')],
        [raw('a'), raw('1234.5'), {'type': 'raw_number', 'text': '1234.5'}],
        [raw('b'), raw('7'), {'type': 'raw_number', 'text': '7'}],
    ])]}],
    'p08-ragged': [{'text': 'P08 ragged rows', 'blocks': [sec('*P08* ragged rows: 3 header cells, then rows of 2 and 4.'), table([T3[0], [raw('two'), raw('cells')], [raw('four'), raw('cells'), raw('in'), raw('row')]])]}],
    'p09a-101-rows': [{'text': 'P09a 101 rows', 'blocks': [table(big(101, 1, 8))]}],
    'p09b-21-cols': [{'text': 'P09b 21 columns', 'blocks': [table(big(2, 21, 6))]}],
    'p09c-10000-chars': [{'text': 'P09c 10,000 cell chars', 'blocks': [sec('*P09c* 100 rows of one 100-char cell: 10,000 characters.'), table(big(100, 1, 100))]}],
    'p09d-10001-chars': [{'text': 'P09d 10,001 cell chars', 'blocks': [table(big(99, 1, 100) + [[raw('x' * 101)]])]}],
    'p09e-two-6000': [{'text': 'P09e two tables of 6,000 cell chars', 'blocks': [table(big(60, 1, 100)), table(big(60, 1, 100, 'y'))]}],
    'p09f-10000-e-acute': [{'text': 'P09f 10,000 é (20,000 UTF-8 bytes)', 'blocks': [table(big(100, 1, 100, 'é'))]}],
    'p09g-10000-emoji': [{'text': 'P09g 10,000 code points, 9,500 of them emoji (19,500 UTF-16 units)', 'blocks': [table(big(100, 1, 100, '😀'))]}],
    'p09h-10000-amp': [{'text': 'P09h 10,000 cell chars, 9,500 of them &', 'blocks': [table(big(100, 1, 100, '&'))]}],
    'p11-markdown-block': [{'text': 'P11 markdown block', 'blocks': [md('**P11** a `markdown` block holding a table.\n\n| Work | Owner | Issue |\n| :--- | :---: | ---: |\n| Validate **10k** envs | Amy | [#1](https://example.com/1) |\n| Port the probe | Bo | #2 |\n\nAfter the table.')]}],
    'p12-column-settings': [{'text': 'P12 column_settings', 'blocks': [
        sec('*P12a* wrapped long column; center, right; `null` skips column 2.'),
        table([[raw('Long'), raw('Skip'), raw('Center'), raw('Right')], [raw(LONG), raw('x'), raw('c'), raw('9')]], column_settings=[{'is_wrapped': True}, None, {'align': 'center'}, {'align': 'right'}]),
        sec('*P12b* the same row unwrapped, `column_settings` shorter than the row.'),
        table([[raw('Long'), raw('Skip'), raw('Center'), raw('Right')], [raw(LONG), raw('x'), raw('c'), raw('9')]], column_settings=[{'is_wrapped': False}]),
    ]}],
    'p13-raw-literal': [{'text': 'P13 raw_text literals', 'blocks': [sec('*P13* `raw_text` cells holding markup.'), table([
        [raw('Sent'), raw('Cell')],
        [raw('mrkdwn bold'), raw('*not bold*')],
        [raw('md bold'), raw('**not bold**')],
        [raw('pipe'), raw('a|b')],
        [raw('mention'), raw(f'<@{ME}>')],
        [raw('entities'), raw('&amp; & < >')],
        [raw('emoji'), raw(':tada:')],
        [raw('newline'), raw('line1\nline2')],
        [raw('url'), raw('https://example.com/3')],
    ])]}],
    'p14-empty-cells': [{'text': 'P14 empty cells', 'blocks': [sec('*P14* empty cells.'), table([[raw('A'), raw('B')], [raw(''), raw('x')], [rich(), raw('y')], [rich(txt('')), raw('z')]])]}],
    'p15-only-table': [{'text': 'P15 a table alone', 'blocks': [table(T3)]}],
    'p16-table-context': [{'text': 'P16 table then context', 'blocks': [sec('*P16* table, then a `context` footer.'), table(T3), ctx('_draft footer_')]}],
    'p03b-update': [
        {'text': 'P03b plain; chat.update adds a table', 'blocks': [sec('*P03b* plain; `chat.update` adds a table.')]},
        {'text': 'P03b table added', 'blocks': [sec('*P03b* table added by `chat.update`.'), table(T3), sec('After.')]},
        {'text': 'P03b table changed', 'blocks': [sec('*P03b* table changed by `chat.update`.'), table([T3[0], [raw('Validate 20k envs'), raw('Amy'), raw('#1')], T3[2]], column_settings=[{}, {}, {'align': 'right'}]), sec('After.')]},
        {'text': 'P03b table removed (blocks: [])', 'blocks': []},
    ],
    'p07c-raw-number': [{'text': 'P07c raw_number (numeric value)', 'blocks': [sec('*P07c* `raw_number` cells with a numeric `value`.'), table([
        [raw('Name'), raw('raw_text'), raw('raw_number')],
        [raw('a'), raw('1234.5'), {'type': 'raw_number', 'value': 1234.5}],
        [raw('b'), raw('7'), {'type': 'raw_number', 'value': 7}],
    ])]}],
    'p07d-raw-number': [{'text': 'P07d raw_number (string value)', 'blocks': [sec('*P07d* `raw_number` cells with a string `value`.'), table([
        [raw('Name'), raw('raw_text'), raw('raw_number')],
        [raw('a'), raw('1234.5'), {'type': 'raw_number', 'value': '1234.5'}],
        [raw('b'), raw('7'), {'type': 'raw_number', 'value': '7'}],
    ])]}],
    'p12b-column-settings': [{'text': 'P12b column_settings', 'blocks': [
        sec('*P12b* wrapped long column; `{}` skips column 2; center, right.'),
        table([[raw('Long'), raw('Skip'), raw('Center'), raw('Right')], [raw(LONG), raw('x'), raw('c'), raw('9')]], column_settings=[{'is_wrapped': True}, {}, {'align': 'center'}, {'align': 'right'}]),
        sec('*P12c* the same row unwrapped, `column_settings` shorter than the row.'),
        table([[raw('Long'), raw('Skip'), raw('Center'), raw('Right')], [raw(LONG), raw('x'), raw('c'), raw('9')]], column_settings=[{'is_wrapped': False}]),
    ]}],
    'p14b-empty-cells': [{'text': 'P14b empty cells', 'blocks': [sec('*P14b* empty cells: an empty `rich_text` section, and a space.'), table([[raw('A'), raw('B')], [rich(), raw('x')], [raw(' '), raw('y')]])]}],
    'p17-bot': [{'text': 'P17 bot token', 'blocks': [sec('*P17* posted with a bot token.'), table(T3), sec('After.')]}],
}


def strip_ids(node):
    """``node`` without ``block_id`` keys, to compare what was sent with what was stored."""
    if isinstance(node, dict):
        return {k: strip_ids(v) for k, v in node.items() if k != 'block_id'}
    if isinstance(node, list):
        return [strip_ids(x) for x in node]
    return node


def read(env, channel, ts):
    body, _ = api(env, 'conversations.history', {'channel': channel, 'latest': ts, 'inclusive': 'true', 'limit': 1})
    msgs = [m for m in body.get('messages', []) if m.get('ts') == ts]
    return msgs[0] if msgs else {'_read_error': body.get('error') or 'not found'}


def run(env, channel, name, steps):
    record = {'name': name, 'env': env, 'steps': []}
    ts = dm = None
    for i, payload in enumerate(steps):
        if ts is None:
            req = {'channel': channel, **payload, 'unfurl_links': False, 'unfurl_media': False}
            resp, _ = api(env, 'chat.postMessage', req)
        else:
            req = {'channel': dm, 'ts': ts, **payload}
            resp, _ = api(env, 'chat.update', req)
        step = {'method': 'chat.postMessage' if ts is None else 'chat.update', 'request': req, 'response': {k: resp.get(k) for k in ('ok', 'error', 'ts', 'channel', 'warning', 'response_metadata')}}
        if resp.get('ok'):
            ts, dm = ts or resp['ts'], dm or resp['channel']
            time.sleep(1.5)
            stored = read(env, dm, ts)
            step['stored'] = stored
            sent = strip_ids(payload.get('blocks'))
            got = strip_ids(stored.get('blocks'))
            step['blocks_equal'] = sent == got
            step['text_equal'] = stored.get('text') == payload.get('text')
        record['steps'].append(step)
        summary = [
            name,
            step['method'],
            'ok' if resp.get('ok') else f'ERROR {resp.get("error")}',
            *(['blocks ' + ('==' if step['blocks_equal'] else '!='), 'text ' + ('==' if step['text_equal'] else '!='), 'stored ' + ','.join(b['type'] for b in step['stored'].get('blocks') or [])] if resp.get('ok') else []),
            *([json.dumps(resp.get('response_metadata'))] if resp.get('response_metadata') else []),
        ]
        print(' | '.join(summary), flush=True)
        if not resp.get('ok'):
            break
        time.sleep(1.5)
    record['ts'], record['channel'] = ts, dm
    (OUT / f'{name}.json').write_text(json.dumps(scrub(env, record), indent=1, ensure_ascii=False) + '\n')


def scrub(env, record):
    """``record`` with the workspace's ids replaced by placeholders (`…1` for a user token, `…2` for a bot token),
    ``bot_profile`` dropped, and ``token`` (user / bot) in place of the env var's name."""
    auth, _ = api(env, 'auth.test')
    n = '2' if auth.get('bot_id') else '1'
    stored = [s['stored'] for s in record['steps'] if 'stored' in s]
    ids = {auth['user_id']: f'U000000000{n}', auth['team_id']: 'T0000000001', ME: 'U0000000001'}
    if record.get('channel'):
        ids[record['channel']] = f'D000000000{n}'
    for m in stored:
        for key, prefix in (('bot_id', 'B'), ('app_id', 'A')):
            if m.get(key):
                ids[m[key]] = f'{prefix}000000000{n}'

    def walk(node):
        if isinstance(node, dict):
            return {k: walk(v) for k, v in node.items() if k not in ('bot_profile', 'user_profile')}
        if isinstance(node, list):
            return [walk(x) for x in node]
        if isinstance(node, str):
            for a, b in ids.items():
                node = node.replace(a, b)
        return node

    record = {'name': record['name'], 'token': 'bot' if n == '2' else 'user', **{k: v for k, v in record.items() if k not in ('name', 'env')}}
    return walk(record)


def reread(env, names):
    """Read each probe's message again: are the block ids (top-level and in cells) the same as on the first read?"""
    for name in names:
        rec = json.loads((OUT / f'{name}.json').read_text())
        last = [s for s in rec['steps'] if 'stored' in s][-1]['stored']
        again = read(env, rec['channel'], rec['ts'])
        ids = lambda m: json.dumps([[b.get('block_id'), [[c.get('block_id') for c in r] for r in b.get('rows', [])]] for b in m.get('blocks') or []])
        print(name, 'ids stable' if ids(last) == ids(again) else f'ids CHANGED {ids(last)[:120]} -> {ids(again)[:120]}', 'blocks ==' if last.get('blocks') == again.get('blocks') else 'blocks !=')


def main():
    if sys.argv[1] == 'reread':
        return reread(sys.argv[2], sys.argv[3:])
    env, channel, *names = sys.argv[1:]
    for name in names or [n for n in PROBES if n != 'p17-bot']:
        run(env, channel, name, PROBES[name])


if __name__ == '__main__':
    main()
