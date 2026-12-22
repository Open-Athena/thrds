#!/usr/bin/env python
"""Write the TS engine's (`src/versions/`) parity fixtures, from what `thrds.versions` / `thrds.versions_view` (and git)
return for synthetic inputs, so the TS tests can assert the port gives exactly the same.

``tests/fixtures/versions-engine/<session>.json``, one per session repo in `CORPUS`, holds ``raw`` (``revisions`` as
`git log` gives them, ``trees``: sha → name → blob id, ``blobs``: id → text, a binary file's decoded with replacement
characters) and ``out``: ``timeline`` (``/api/revisions``), ``snapshots`` and ``messages`` per sha (``/api/snapshot``,
``/api/messages``), ``diffs`` (``/api/diff`` for each revision against its parent, with and without ``ws``, and a few
wider pairs both ways), ``lines`` (``/api/lines`` for the same pairs), ``history`` (``/api/history`` for every message
at a few revisions), and ``thresholds`` (each revision's diff under non-default pairing thresholds).

``tests/fixtures/versions-fuzz.json`` holds seeded random cases (`fuzz`): file pairs with `git diff --no-index`'s hunks,
a batch of renamed files with `git diff -M`'s pairs and scores, and message pairs with their `message_diff`s.

Commit dates and the random seed are fixed, so the fixtures are the same on every run. Everything is synthetic: no real
Slack IDs, workspaces or posts.

    ~/c/thrds/.venv/bin/python scripts/versions_engine_fixtures.py [--thrds ~/c/thrds]
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from contextlib import closing, nullcontext
from pathlib import Path

from click import command, option

HERE = Path(__file__).resolve().parent.parent
OUT = HERE / 'tests' / 'fixtures' / 'versions-engine'


def git(d: Path, *args: str) -> str:
    return subprocess.run(['git', *args], cwd=d, check=True, capture_output=True, text=True).stdout


class Repo:
    """A session repo built commit by commit, with fixed dates, so its shas are stable."""

    def __init__(self, d: Path):
        self.d = d
        self.shas: list[str] = []
        self.n = 0
        d.mkdir(parents=True)
        git(d, 'init', '-q', '-b', 'main')
        git(d, 'config', 'user.email', 'test@example.com')
        git(d, 'config', 'user.name', 'Test')

    def commit(self, msg: str, files: dict[str, str | dict | bytes | None], mv: list[tuple[str, str]] = ()) -> str:
        import yaml
        for old, new in mv:
            git(self.d, 'mv', old, new)
        for name, content in files.items():
            path = self.d / name
            if content is None:
                git(self.d, 'rm', '-q', name)
                continue
            if isinstance(content, bytes):
                path.write_bytes(content)
            else:
                path.write_text(yaml.safe_dump(content, sort_keys=False) if isinstance(content, dict) else content)
            git(self.d, 'add', name)
        self.n += 1
        date = f'2026-12-01T00:{self.n:02d}:00+00:00'
        env = {**os.environ, 'GIT_AUTHOR_DATE': date, 'GIT_COMMITTER_DATE': date}
        subprocess.run(
            ['git', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--allow-empty', '-m', msg],
            cwd=self.d, check=True, capture_output=True, env=env,
        )
        sha = git(self.d, 'rev-parse', 'HEAD').strip()
        self.shas.append(sha)
        return sha


def threads_state(states: dict, **extra) -> dict:
    return {'session_id': 'sid', 'platform': 'slack', 'threads': states, **extra}


DRAFT = {'state': 'draft'}

# --- the corpus ---


def demo(r: Repo) -> None:
    """`tests.test_versions.build_demo`'s shape: legacy doc → migrate → edits → reorder → promote → rename, with
    staging and upstream refs."""
    legacy = (
        'Intro line.\n\n=== alpha\n\nAlpha OP with a [link](https://a.example/one).\n\n+++\n\nAlpha reply one.\n\n'
        '=== beta\n\nBeta OP.\n'
    )
    alpha = 'Alpha OP with a [link](https://a.example/one).\n\n+++\n\nAlpha reply one.\n'
    alpha2 = 'Alpha OP with a [link](https://a.example/two).\n\n+++\n\nAlpha reply one, revised.\n'
    r.commit('thrds: init demo', {'thrds.yml': {'session_id': 'sid', 'doc_path': 'demo.md', 'platform': 'slack'}, 'demo.md': legacy})
    r.commit('thrds: migrate demo.md → per-thread files', {
        'demo.md': None, '00-preamble.md': 'Intro line.\n', '01-alpha.md': alpha, '02-beta.md': 'Beta OP.\n',
        'thrds.yml': threads_state({'preamble': DRAFT, 'alpha': DRAFT, 'beta': DRAFT}),
    })
    r.commit('v2: edit alpha, reply in beta', {'01-alpha.md': alpha2, '02-beta.md': 'Beta OP.\n\n+++\n\nBeta reply.\n'})
    r.commit('thrds: reorder', {}, mv=[('01-alpha.md', '02-alpha.md.tmp'), ('02-beta.md', '01-beta.md'), ('02-alpha.md.tmp', '02-alpha.md')])
    posted = {'state': 'posted', 'remotes': {'prod': {'channel': 'C1', 'msg_ts': ['1.1', '1.2']}}}
    names = {'channel_names': {'C1': 'general'}}
    r.commit('thrds: promote alpha', {'thrds.yml': threads_state({'preamble': DRAFT, 'alpha': posted, 'beta': DRAFT}, **names)})
    r.commit('rename alpha', {'thrds.yml': threads_state({'preamble': DRAFT, 'alpha2': posted, 'beta': DRAFT}, **names)}, mv=[('02-alpha.md', '02-alpha2.md')])
    git(r.d, 'update-ref', 'refs/remotes/staging', r.shas[2])
    git(r.d, 'update-ref', 'refs/heads/upstream', r.shas[2])


TABLE_A = '| name | n |\n|---|---|\n| x | 1 |\n| y | 2 |'
TABLE_B = '| name | n |\n|:---|---:|\n| x | 1 |\n| y | 3 |\n| z | 4 |'
TABLE_C = '| name | kind | n |\n|---|---|---|\n| x | a | 1 |\n| z | **b** | 4 |'


def rich(r: Repo) -> None:
    """Every block shape, sender profiles, others' replies, custom and standard emoji, reactions lines and images."""
    plan = (
        '---\nsender.bot.name: Planner Bot\nsender.bot.avatar: :robot_face:\nsender.ext.name: Ext\n'
        'sender.ext.avatar: https://img.example/ext.png\nop_sender: bot\n---\n\n'
        '# Plan :tada: for the week\n\nIntro with **bold**, _italic_, ~~struck~~, `code`, a <https://x.example/a> link, '
        '[named](https://x.example/b), <@U123> and <#C123>, <!here>.\n\n'
        '- one ![:custom:](emoji-custom.png)\n    - nested *em*\n        - deeper\n- two\n1. first\n2. second\n\n'
        '> quoted line\n> second quoted\n\n```py\nx = 1\ny = 2\n```\n\n---\n\n'
        f'{TABLE_A}\n\n![chart](https://img.example/chart.png)\n\n'
        '+++ @alice\n\nLooks good :+1:\n\n+++ as ext\n\nExternal note.\n\n+++\n\nThanks!\n\n<!-- reactions: +1 custom 👍 -->\n'
    )
    plan2 = (
        '---\nsender.bot.name: Planner Bot\nsender.bot.avatar: :robot_face:\nsender.ext.name: Ext\n'
        'sender.ext.avatar: https://img.example/ext.png\nop_sender: bot\n---\n\n'
        '# Plan :tada: for next week\n\nIntro with **bold**, _italic_, `code`, a <https://x.example/a> link, '
        '[renamed](https://x.example/b), <@U123> and <#C123>, <!channel>.\n\n'
        '- one ![:custom:](emoji-custom.png)\n    - nested *emphasis*\n- two, longer now\n- three\n1. first\n2. second\n\n'
        '> quoted line, edited\n\n```py\nx = 1\ny = 3\nz = 4\n```\n\n***\n\n'
        f'<!-- table: wrap=1 -->\n{TABLE_B}\n\n![chart v2](https://img.example/chart2.png)\n\n'
        '+++ @alice\n\nLooks good :+1:\n\n+++ as bot\n\nExternal note.\n\n+++\n\nThanks!\n\n<!-- reactions: white_check_mark -->\n'
    )
    plan3 = plan2.replace(TABLE_B, TABLE_C).replace('<!-- table: wrap=1 -->\n', '')
    other = 'Other thread OP.\n\n+++\n\nA reply with :smile: and :not_an_emoji_name: and a https://x.example/path).\n'
    r.commit('thrds: init rich', {
        'thrds.yml': threads_state({'plan': DRAFT, 'other': DRAFT}),
        '01-plan.md': plan, '02-other.md': other, 'emoji-custom.png': b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR',
    })
    r.commit('edit the plan', {'01-plan.md': plan2})
    r.commit('table columns', {'01-plan.md': plan3})
    staged = {'state': 'staged', 'remotes': {'staging': {'channel': 'D1', 'msg_ts': ['2.1', '2.2', '2.3', '2.4']}}}
    r.commit('thrds: push', {'thrds.yml': threads_state({'plan': staged, 'other': DRAFT})})


def edits(r: Repo) -> None:
    """Message- and block-level edits: rewrites past pairing, moves, inserts, deletes, whitespace, and thread
    adds, removals and a rename with edits."""
    a = (
        'Kickoff: the budget nets out about the same as last month.\n\n+++\n\nSecond message, short.\n\n+++\n\n'
        'Third message talks about the schedule and the venue for the event.\n\n+++\n\nFourth.\n'
    )
    b = (
        'Kickoff: the budget nets out a bit higher than last month.\n\n+++\n\n'
        'Third message talks about the schedule and the venue for the event.\n\n+++\n\nSecond message, short.\n\n'
        '+++\n\nA brand new message.\n'
    )
    c = (
        'Kickoff:  the budget nets out a bit higher than last month.   \n\n+++\n\n'
        'Third message talks about the schedule and the venue for the event.\n\n+++\n\nSecond message, short.\n\n'
        '+++\n\nA brand new message.\n'
    )
    items = (
        'List:\n\n- Budget nets out about the same for the team as the number we agreed on last month.\n'
        '    - It adds some overhead for us over the quarter.\n- two\n- three\n'
    )
    items2 = (
        'List:\n\n- Budget splits the difference: it costs us a bit more than the number we agreed on, and the team '
        'gets a bit less after overhead.\n- two\n- three, now edited\n- four\n'
    )
    r.commit('thrds: init edits', {
        'thrds.yml': threads_state({'main': DRAFT, 'list': DRAFT, 'gone': DRAFT}),
        '01-main.md': a, '02-list.md': items, '03-gone.md': 'This thread will be removed.\n',
    })
    r.commit('rewrite and reorder', {'01-main.md': b, '02-list.md': items2})
    r.commit('whitespace only', {'01-main.md': c})
    r.commit('drop a thread, add one', {'03-gone.md': None, '03-fresh.md': 'A fresh thread.\n\n+++\n\nWith a reply.\n'})
    renamed = items2.replace('- four\n', '- four, after the rename\n')
    r.commit('thrds: reorder', {'02-list.md': None, '02-items.md': renamed})
    r.commit('state changes', {'thrds.yml': threads_state({
        'main': {'state': 'posted', 'remotes': {'prod': {'channel': 'C9', 'thread_ts': '9.0', 'msg_ts': ['9.1', '9.2', '9.3', '9.4']}}},
        'items': {'state': 'posted', 'remotes': {'prod': {'channel': 'C9', 'msg_ts': ['8.1']}}},
        'fresh': {'state': 'posted', 'remotes': {'prod': {'channel': 'C9', 'msg_ts': ['7.1', '7.2']}}},
    }, channel_names={'C9': 'events'})})
    moved = c.replace('A brand new message.', 'A brand new message, edited after posting.')
    r.commit('thrds: pull', {'01-main.md': moved})


def errors(r: Repo) -> None:
    """Files that don't parse, and the legacy layouts: `thrds.json`, a doc without state, an error in a doc."""
    r.commit('thrds: init broken', {
        'thrds.json': json.dumps({'doc_path': 'doc.md', 'prod_channel': 'C5', 'prod_threads': {'C5': ['one']}}),
        'doc.md': 'Preamble.\n\n=== one\n\nOne OP.\n\n+++ bad delimiter\n\nReply.\n',
    })
    r.commit('fix the doc', {'doc.md': 'Preamble.\n\n=== one\n\nOne OP.\n\n+++\n\nReply.\n\n===\n\nUnslugged OP.\n'})
    r.commit('thrds: migrate', {
        'doc.md': None, 'thrds.json': None,
        'thrds.yml': threads_state({'one': DRAFT}),
        '01-one.md': 'One OP.\n\n+++\n\n',
        '02-two.md': '---\nop_sender: nobody\n---\n\nTwo OP.\n',
        '03-three.md': '=== three\n\nOld syntax.\n',
        '04-four.md': '---\nchannel: C1\nbogus: x\n---\n\nFour.\n',
    })
    r.commit('fix them', {
        '01-one.md': 'One OP.\n\n+++\n\nReply now.\n',
        '02-two.md': 'Two OP.\n',
        '03-three.md': 'Three.\n',
        '04-four.md': 'Four.\n',
    })


def unicode(r: Repo) -> None:
    """Non-ASCII words, punctuation runs and emoji characters: Python's `\\w`, `\\s` and lengths in code points."""
    r.commit('thrds: init unicode', {
        'thrds.yml': threads_state({'u': DRAFT}),
        '01-u.md': 'Café naïve — résumé 日本語 テキスト 🎉🎉 done…\n\n+++\n\nÜber straße：ﬁne ½ ² nbsp\n',
    })
    r.commit('edit unicode', {'01-u.md': 'Café naïf — résumé 日本語 テキスト 🎉 done!\n\n+++\n\nÜber Straße：fine ½ ³ nbsp\n'})


def capture(r: Repo) -> None:
    """A capture session: no `thrds.yml` in the tree, so the doc is found by the hint, or as the only `.md`."""
    r.commit('thrds: capture', {'notes.md': 'Captured.\n\n=== a\n\nA.\n', 'README.md': 'Not a doc.\n'})
    r.commit('edit', {'notes.md': 'Captured, edited.\n\n=== a\n\nA, edited.\n\n=== b\n\nB.\n'})


CORPUS = {'demo': (demo, None), 'rich': (rich, None), 'edits': (edits, None), 'errors': (errors, None), 'unicode': (unicode, None), 'capture': (capture, 'notes.md')}

# --- dumping ---


def raw(repo: Path) -> dict:
    from thrds.versions import revisions
    revs = [{k: v for k, v in r.to_json().items() if k != 'kind'} for r in revisions(repo)]
    trees: dict[str, dict[str, str]] = {}
    blobs: dict[str, str] = {}
    for r in revs:
        tree = {}
        for line in git(repo, 'ls-tree', '-z', r['sha']).split('\0'):
            if not line:
                continue
            meta, name = line.split('\t', 1)
            mode, kind, oid = meta.split(' ')
            if kind == 'blob' and mode.startswith('100'):
                tree[name] = oid
                if oid not in blobs:
                    data = subprocess.run(['git', 'cat-file', 'blob', oid], cwd=repo, check=True, capture_output=True).stdout
                    blobs[oid] = data.decode(errors='replace')
        trees[r['sha']] = tree
    return {'revisions': revs, 'trees': trees, 'blobs': blobs}


# Non-default pairing thresholds (the TS engine's options), applied by patching `thrds.versions`' constants.
THRESHOLDS = [
    {'merge': 0.3, 'containment': 0.9, 'minContained': 3, 'pair': 0.5},
    {'merge': 0.8, 'containment': 0.5, 'minContained': 8, 'pair': 0.05},
]


def threshold_diffs(repo: Path, doc_hint: str | None) -> list[dict]:
    """Each revision's diff against its parent under each of `THRESHOLDS`."""
    from unittest.mock import patch
    from thrds.versions import Session
    out = []
    for t in THRESHOLDS:
        names = {'SIMILARITY': t['merge'], 'CONTAINMENT': t['containment'], 'MIN_CONTAINED_WORDS': t['minContained'], 'WORD_SIMILARITY': t['pair']}
        with patch.multiple('thrds.versions', **names), closing(Session(repo, doc_hint=doc_hint)) as s:
            out.append({'options': t, 'diffs': [{'b': r['sha'], 'diff': s.diff(None, r['sha'])} for r in s.timeline()]})
    return out


def outputs(repo: Path, doc_hint: str | None) -> dict:
    from thrds.versions import Session
    from thrds.versions_view import messages_json, snapshot_json
    with closing(Session(repo, doc_hint=doc_hint)) as s:
        timeline = s.timeline()
        shas = [r['sha'] for r in timeline]
        diffs = []
        lines = []
        for sha in shas:
            for ws in (False, True):
                d = s.diff(None, sha, ws=ws)
                diffs.append({'a': None, 'b': sha, 'ws': ws, 'diff': d})
            lines.append({'a': None, 'b': sha, 'files': s.lines(None, sha)})
        if len(shas) > 1:
            for a, b in ((shas[-1], shas[0]), (shas[0], shas[-1]), (shas[len(shas) // 2], shas[0])):
                diffs.append({'a': a, 'b': b, 'ws': False, 'diff': s.diff(a, b)})
                lines.append({'a': a, 'b': b, 'files': s.lines(a, b)})
        history = []
        for sha in {shas[0], shas[len(shas) // 2]}:
            for t in s.snapshot(sha).threads:
                for i in range(len(t.messages)):
                    try:
                        versions = s.history(sha, t.slug, i)
                    except Exception as e:  # noqa: BLE001 — a message the chain can't follow is a fixture too
                        versions = {'error': str(e)}
                    history.append({'sha': sha, 'slug': t.slug, 'i': i, 'versions': versions})
        history.sort(key=lambda h: (shas.index(h['sha']), h['slug'], h['i']))
        return {
            'timeline': timeline,
            'snapshots': {sha: snapshot_json(s, sha) for sha in shas},
            'messages': {sha: messages_json(s, sha) for sha in shas},
            'diffs': diffs,
            'lines': lines,
            'history': history,
            'thresholds': threshold_diffs(repo, doc_hint),
        }


LINES = [
    '', '', '', '+++', '+++ @alice', '---', 'op_sender: bot', '# Heading', '## Sub', '- item', '- item two', '    - nested',
    '1. first', '2. second', '> quoted', '```', 'x = 1', '    indented', '\tTabbed', 'Some prose here.', 'More prose.',
    'Another line of text.', '_private', '$var', '| a | b |', '|---|---|', '| 1 | 2 |', 'Thanks!', 'Same', 'Same',
]


def fuzz_text(rng, n: int) -> str:
    lines = [rng.choice(LINES) if rng.random() < 0.7 else f'Line {rng.randrange(40)}' for _ in range(n)]
    return '\n'.join(lines) + ('\n' if rng.random() < 0.9 else '')


def mutate(rng, text: str) -> str:
    lines = text.split('\n')
    for _ in range(rng.randrange(1, 6)):
        op = rng.randrange(4)
        k = rng.randrange(len(lines) + 1)
        if op == 0:
            lines[k:k] = [rng.choice(LINES) for _ in range(rng.randrange(1, 5))]
        elif op == 1 and lines:
            del lines[k:k + rng.randrange(1, 4)]
        elif op == 2 and lines:
            lines[min(k, len(lines) - 1)] = rng.choice(LINES)
        elif lines:
            j = rng.randrange(len(lines))
            block = lines[j:j + rng.randrange(1, 4)]
            del lines[j:j + len(block)]
            k = rng.randrange(len(lines) + 1)
            lines[k:k] = block
    return '\n'.join(lines)


WORDS = (
    'the budget nets out about same as last month team plan venue schedule a bit more less after overhead we agreed '
    'on number quarter costs us event talk review **bold** _it_ `code` :tada: [link](https://x.example/a) <@U1>'
).split()
SHAPES = ['{}', '- {}', '    - {}', '1. {}', '# {}', '> {}', '{}', '{}']


def fuzz_message(rng) -> str:
    blocks = []
    for _ in range(rng.randrange(1, 7)):
        words = ' '.join(rng.choice(WORDS) for _ in range(rng.randrange(1, 18)))
        blocks.append(rng.choice(SHAPES).format(words))
    if rng.random() < 0.15:
        blocks.append('| a | b |\n|---|---|\n| ' + rng.choice(WORDS) + ' | ' + rng.choice(WORDS) + ' |')
    if rng.random() < 0.1:
        blocks.append('```\n' + rng.choice(WORDS) + '\n' + rng.choice(WORDS) + '\n```')
    return '\n\n'.join(blocks)


def edit_message(rng, md: str) -> str:
    blocks = md.split('\n\n')
    for _ in range(rng.randrange(1, 5)):
        k = rng.randrange(len(blocks))
        op = rng.randrange(5)
        if op == 0:
            words = blocks[k].split(' ')
            for _ in range(rng.randrange(1, 4)):
                j = rng.randrange(len(words))
                words[j] = rng.choice(WORDS)
            blocks[k] = ' '.join(words)
        elif op == 1:
            blocks.insert(k, rng.choice(SHAPES).format(' '.join(rng.choice(WORDS) for _ in range(rng.randrange(1, 10)))))
        elif op == 2 and len(blocks) > 1:
            del blocks[k]
        elif op == 3:
            j = rng.randrange(len(blocks))
            blocks[k], blocks[j] = blocks[j], blocks[k]
        else:
            blocks[k] = blocks[k] + ' ' + ' '.join(rng.choice(WORDS) for _ in range(rng.randrange(1, 12)))
    return '\n\n'.join(blocks)


def message_fuzz(rng) -> list[dict]:
    """`message_diff` for random message pairs: at the default thresholds with and without ``ws``, and at each of
    `THRESHOLDS`."""
    from unittest.mock import patch
    from thrds.versions import Message, message_diff, parse_blocks
    pairs = []
    for _ in range(150):
        a = fuzz_message(rng)
        b = edit_message(rng, a) if rng.random() < 0.9 else fuzz_message(rng)
        pairs.append((a, b))
    out = []
    for t in [None, *THRESHOLDS]:
        names = {} if t is None else {
            'SIMILARITY': t['merge'], 'CONTAINMENT': t['containment'], 'MIN_CONTAINED_WORDS': t['minContained'], 'WORD_SIMILARITY': t['pair'],
        }
        with patch.multiple('thrds.versions', **names) if names else nullcontext():
            for a, b in pairs:
                for ws in (False, True) if t is None else (False,):
                    d = message_diff(Message(a, parse_blocks(a)), Message(b, parse_blocks(b)), ws)
                    out.append({'options': t, 'a': a, 'b': b, 'ws': ws, 'diff': d})
    return out


def fuzz(d: Path) -> dict:
    """`git diff --no-index` hunks for random file pairs, `git diff -M` renames for a batch of edited files, and
    `message_diff`s of random message pairs (`message_fuzz`)."""
    import random
    rng = random.Random(20261222)
    d.mkdir()
    pairs = []
    for _ in range(300):
        a = fuzz_text(rng, rng.randrange(0, 40))
        b = mutate(rng, a) if rng.random() < 0.85 else fuzz_text(rng, rng.randrange(0, 40))
        (d / 'a').write_text(a)
        (d / 'b').write_text(b)
        out = subprocess.run(
            ['git', 'diff', '--no-index', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', 'a', 'b'], cwd=d, capture_output=True, text=True,
        ).stdout
        hunks = out.split('\n+++ b/b\n', 1)[1] if '\n+++ b/b\n' in out else ''
        pairs.append({'a': a, 'b': b, 'hunks': hunks})
    r = Repo(d / 'renames')
    before = {f'{k:02d}-f{k}.md': fuzz_text(rng, rng.randrange(8, 40)) for k in range(30)}
    r.commit('before', dict(before))
    after: dict = {name: None for name in before}
    for name, text in before.items():
        roll = rng.random()
        if roll < 0.5:
            after[f'{name[:-3]}-moved.md'] = mutate(rng, text) if rng.random() < 0.8 else text
        elif roll < 0.6:
            after[f'{name[:-3]}-new.md'] = fuzz_text(rng, rng.randrange(8, 40))
    r.commit('after', after)
    raw = git(r.d, 'diff', '-M', '--raw', '-z', r.shas[0], r.shas[1]).split('\0')
    renames = []
    k = 0
    while k < len(raw) - 1:
        status = raw[k].split()[-1]
        if status[0] == 'R':
            renames.append({'from': raw[k + 1], 'to': raw[k + 2], 'similarity': int(status[1:])})
            k += 3
        else:
            k += 2
    trees = {}
    blobs = {}
    for sha in r.shas:
        tree = {}
        for line in git(r.d, 'ls-tree', '-z', sha).split('\0'):
            if line:
                meta, name = line.split('\t', 1)
                oid = meta.split(' ')[2]
                tree[name] = oid
                blobs[oid] = git(r.d, 'cat-file', 'blob', oid)
        trees[sha] = tree
    return {
        'pairs': pairs,
        'renames': {'a': trees[r.shas[0]], 'b': trees[r.shas[1]], 'blobs': blobs, 'renames': renames},
        'messages': message_fuzz(rng),
    }


@command(help=__doc__.split('\n\n')[0])
@option('-t', '--thrds', default=str(Path.home() / 'c' / 'thrds'), help='The `py` checkout to import thrds from.')
def main(thrds: str) -> None:
    sys.path.insert(0, thrds)
    OUT.mkdir(parents=True, exist_ok=True)
    tmp = HERE / 'tmp'
    tmp.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=tmp) as d:
        for name, (build, hint) in CORPUS.items():
            r = Repo(Path(d) / name)
            build(r)
            data = {'session': name, 'docHint': hint, 'raw': raw(r.d), 'out': outputs(r.d, hint)}
            path = OUT / f'{name}.json'
            path.write_text(json.dumps(data, indent=1, ensure_ascii=False) + '\n')
            print(f'wrote {path.relative_to(HERE)}', file=sys.stderr)
        path = HERE / 'tests' / 'fixtures' / 'versions-fuzz.json'
        path.write_text(json.dumps(fuzz(Path(d) / 'fuzz'), separators=(',', ':'), ensure_ascii=False) + '\n')
        print(f'wrote {path.relative_to(HERE)}', file=sys.stderr)


if __name__ == '__main__':
    main()
