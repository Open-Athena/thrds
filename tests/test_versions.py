"""`thrds.versions`: revisions, snapshots across layouts, and semantic diffs (`specs/version-viewer.md`)."""
from __future__ import annotations

import re
import subprocess
from pathlib import Path

import pytest
import yaml

from thrds.versions import (
    EMPTY_TREE,
    Message,
    Pair,
    Session,
    SnapThread,
    align,
    _similarity,
    block_diff,
    commit_kind,
    message_diff,
    parse_blocks,
    render_text,
    thread_diff,
)


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(['git', *args], cwd=repo, check=True, capture_output=True, text=True).stdout


class Repo:
    """A session repo built commit by commit; ``shas`` in commit order."""

    def __init__(self, d: Path):
        self.d = d
        self.shas: list[str] = []
        _git(d, 'init', '-q', '-b', 'main')
        _git(d, 'config', 'user.email', 'test@example.com')
        _git(d, 'config', 'user.name', 'Test')

    def commit(self, msg: str, files: dict[str, str | dict | None]) -> str:
        for name, content in files.items():
            path = self.d / name
            if content is None:
                _git(self.d, 'rm', '-q', name)
                continue
            path.write_text(yaml.safe_dump(content, sort_keys=False) if isinstance(content, dict) else content)
            _git(self.d, 'add', name)
        _git(self.d, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', msg)
        sha = _git(self.d, 'rev-parse', 'HEAD').strip()
        self.shas.append(sha)
        return sha


LEGACY_DOC = """Intro line.

=== alpha

Alpha OP with a [link](https://a.example/one).

+++

Alpha reply one.

=== beta

Beta OP.
"""

ALPHA = 'Alpha OP with a [link](https://a.example/one).\n\n+++\n\nAlpha reply one.\n'
ALPHA_V2 = 'Alpha OP with a [link](https://a.example/two).\n\n+++\n\nAlpha reply one, revised.\n'


def _threads(states: dict[str, dict]) -> dict:
    return {'session_id': 'sid', 'platform': 'slack', 'threads': states}


def build_demo(d: Path) -> Repo:
    """A session in ``d``: init (legacy doc) → migrate → edits → reorder → promote → rename, with staging and
    upstream refs."""
    r = Repo(d)
    r.commit('thrds: init demo', {
        'thrds.yml': {'session_id': 'sid', 'doc_path': 'demo.md', 'platform': 'slack'},
        'demo.md': LEGACY_DOC,
    })
    draft = {'state': 'draft'}
    r.commit('thrds: migrate demo.md → per-thread files', {
        'demo.md': None,
        '00-preamble.md': 'Intro line.\n',
        '01-alpha.md': ALPHA,
        '02-beta.md': 'Beta OP.\n',
        'thrds.yml': _threads({'preamble': draft, 'alpha': draft, 'beta': draft}),
    })
    r.commit('v2: edit alpha, reply in beta', {
        '01-alpha.md': ALPHA_V2,
        '02-beta.md': 'Beta OP.\n\n+++\n\nBeta reply.\n',
    })
    _git(r.d, 'mv', '01-alpha.md', '02-alpha.md.tmp')
    _git(r.d, 'mv', '02-beta.md', '01-beta.md')
    _git(r.d, 'mv', '02-alpha.md.tmp', '02-alpha.md')
    r.commit('thrds: reorder', {})
    posted = {
        'state': 'posted',
        'remotes': {'prod': {'channel': 'C1', 'msg_ts': ['1.1', '1.2']}},
    }
    r.commit('thrds: promote alpha', {
        'thrds.yml': {**_threads({'preamble': draft, 'alpha': posted, 'beta': draft}), 'channel_names': {'C1': 'general'}},
    })
    _git(r.d, 'mv', '02-alpha.md', '02-alpha2.md')
    r.commit('rename alpha', {
        'thrds.yml': {**_threads({'preamble': draft, 'alpha2': posted, 'beta': draft}), 'channel_names': {'C1': 'general'}},
    })
    _git(r.d, 'update-ref', 'refs/remotes/staging', r.shas[2])
    _git(r.d, 'update-ref', 'refs/heads/upstream', r.shas[2])
    return r


@pytest.fixture(scope='module')
def repo(tmp_path_factory) -> Repo:
    """`build_demo`, shared by the module's tests, which only read it."""
    return build_demo(tmp_path_factory.mktemp('session'))


@pytest.fixture(scope='module')
def session(repo):
    s = Session(repo.d)
    yield s
    s.close()


# --- revisions ---


def test_commit_kind():
    assert [commit_kind(m) for m in ('thrds: push staging', 'thrds: forward-port state', 'v2: tweaks')] == [
        'push', 'thrds', 'edit',
    ]


def test_timeline(repo, session):
    assert [(r['sha'], r['kind'], r['refs'], r['summary']) for r in session.timeline()] == [
        (repo.shas[5], 'edit', ['HEAD'], 'alpha → alpha2'),
        (repo.shas[4], 'promote', [], 'alpha: state draft → posted, target – → #general'),
        (repo.shas[3], 'reorder', [], 'beta: moved 02 → 01 · alpha: moved 01 → 02'),
        (repo.shas[2], 'edit', ['upstream', 'staging'], 'alpha: 2 messages edited · beta: +1 message'),
        (repo.shas[1], 'migrate', [], 'split into per-thread files'),
        (repo.shas[0], 'init', [], '3 threads: preamble, alpha, beta'),
    ]


# --- snapshots ---


def test_legacy_snapshot_splits_like_migrate(repo, session):
    snap = session.snapshot(repo.shas[0])
    assert snap.layout == 'doc'
    assert [(t.slug, t.index, t.file, t.state, [m.md for m in t.messages]) for t in snap.threads] == [
        ('preamble', 0, 'demo.md', 'draft', ['Intro line.']),
        ('alpha', 1, 'demo.md', 'draft', ['Alpha OP with a [link](https://a.example/one).', 'Alpha reply one.']),
        ('beta', 2, 'demo.md', 'draft', ['Beta OP.']),
    ]


def test_migrate_is_a_layout_change_only(repo, session):
    d = session.diff(None, repo.shas[1])
    assert (d['layout'], [(t['slug'], t['op']) for t in d['threads']]) == (
        ['doc', 'threads'], [('preamble', 'same'), ('alpha', 'same'), ('beta', 'same')],
    )


def test_posted_message_ids(repo, session):
    alpha = session.snapshot(repo.shas[4]).threads[2]
    assert (alpha.slug, alpha.state, alpha.target, [m.ids for m in alpha.messages]) == (
        'alpha', 'posted', '#general', [('prod:1.1',), ('prod:1.2',)],
    )


def test_root_diff_is_against_the_empty_tree(repo, session):
    assert session.parent(repo.shas[0]) == EMPTY_TREE


# --- diffs ---


def test_link_url_change_is_a_change_with_the_same_text(repo, session):
    d = session.diff(None, repo.shas[2])
    alpha = d['threads'][1]
    assert [b['segs'] for b in alpha['messages'][0]['blocks']] == [[
        {'op': 'eq', 'type': 'text', 'text': 'Alpha OP with a '},
        {'op': 'del', 'type': 'link', 'url': 'https://a.example/one', 'text': 'link'},
        {'op': 'ins', 'type': 'link', 'url': 'https://a.example/two', 'text': 'link'},
        {'op': 'eq', 'type': 'text', 'text': '.'},
    ]]


def test_word_insertion(repo, session):
    d = session.diff(None, repo.shas[2])
    assert d['threads'][1]['messages'][1]['blocks'][0]['segs'] == [
        {'op': 'eq', 'type': 'text', 'text': 'Alpha reply one'},
        {'op': 'ins', 'type': 'text', 'text': ', revised'},
        {'op': 'eq', 'type': 'text', 'text': '.'},
    ]


def test_render_text(repo, session):
    a, b = repo.shas[1], repo.shas[2]
    assert render_text(session.diff(a, b)).split('\n') == [
        f'{a[:7]}..{b[:7]}  alpha: 2 messages edited · beta: +1 message',
        '',
        '== alpha (01-alpha.md): edited',
        '-- message 1: edited',
        '   Alpha OP with a [-[link](https://a.example/one)-]{+[link](https://a.example/two)+}.',
        '-- message 2: edited',
        '   Alpha reply one{+, revised+}.',
        '',
        '== beta (02-beta.md): edited',
        '-- message 2: added',
        '   {+Beta reply.+}',
        '',
    ]


def test_rename_event(repo, session):
    d = session.diff(None, repo.shas[5])
    assert [(t['slug'], t['op'], t['events']) for t in d['threads']] == [
        ('preamble', 'same', []),
        ('beta', 'same', []),
        ('alpha2', 'same', [{'type': 'rename', 'from': 'alpha', 'to': 'alpha2'}]),
    ]


def test_message_history_follows_renames(repo, session):
    versions = session.history(repo.shas[5], 'alpha2', 1)
    assert [(v['sha'], v['slug'], v['index'], v['diff']['op']) for v in versions] == [
        (repo.shas[0], 'alpha', 1, 'ins'),
        (repo.shas[2], 'alpha', 1, 'edit'),
    ]


def test_lines(repo, session):
    files = session.lines(repo.shas[1], repo.shas[2])
    beta = re.sub(r'^index \S+', 'index <ids>', files[1]['patch'], flags=re.M)
    assert ([(f['a'], f['b']) for f in files], beta.split('\n')) == (
        [('01-alpha.md', '01-alpha.md'), ('02-beta.md', '02-beta.md')],
        [
            'diff --git a/02-beta.md b/02-beta.md',
            'index <ids> 100644',
            '--- a/02-beta.md',
            '+++ b/02-beta.md',
            '@@ -1 +1,5 @@',
            ' Beta OP.',
            '+',
            '++++',
            '+',
            '+Beta reply.',
            '',
        ],
    )


# --- blocks ---



def test_lines_names_binary_and_mode_only_changes(tmp_path):
    r = Repo(tmp_path)
    r.commit('init', {'01-a.md': 'A\n'})
    (tmp_path / 'e.png').write_bytes(b'\x89PNG\r\n\x1a\n\x00\x00')
    _git(tmp_path, 'add', 'e.png')
    _git(tmp_path, 'update-index', '--chmod=+x', '01-a.md')
    r.commit('emoji, mode', {})
    _git(tmp_path, 'rm', '-q', 'e.png')
    r.commit('drop emoji', {})
    s = Session(tmp_path)
    try:
        names = [[(f['a'], f['b']) for f in s.lines(None, sha)] for sha in r.shas[1:]]
    finally:
        s.close()
    assert names == [[('01-a.md', '01-a.md'), (None, 'e.png')], [('e.png', None)]]

def test_parse_blocks():
    md = '\n'.join([
        '# Title',
        '',
        'Para line one',
        'line two with **bold**.',
        '',
        '- item one',
        '  continued',
        '1. numbered',
        '',
        '> quoted',
        '> more',
        '',
        '```py',
        'x = 1',
        '```',
        '',
        '---',
        '',
        '| a | b |',
        '|---|--:|',
        '| 1 | 2 |',
        '',
        '![chart](https://img.example/c.png)',
    ])
    blocks = parse_blocks(md)
    assert [(b.kind, b.prefix, b.els, b.lang, b.lines, b.rows, b.aligns, b.url, b.alt) for b in blocks] == [
        ('heading', '# ', [{'type': 'text', 'text': 'Title'}], '', [], [], [], '', ''),
        ('para', '', [
            {'type': 'text', 'text': 'Para line one\nline two with '},
            {'type': 'text', 'text': 'bold', 'style': {'bold': True}},
            {'type': 'text', 'text': '.'},
        ], '', [], [], [], '', ''),
        ('item', '- ', [{'type': 'text', 'text': 'item one\ncontinued'}], '', [], [], [], '', ''),
        ('item', '1. ', [{'type': 'text', 'text': 'numbered'}], '', [], [], [], '', ''),
        ('quote', '', [{'type': 'text', 'text': 'quoted\nmore'}], '', [], [], [], '', ''),
        ('code', '', [], 'py', ['x = 1'], [], [], '', ''),
        ('rule', '', [], '', [], [], [], '', ''),
        ('table', '', [], '', [], [['a', 'b'], ['1', '2']], [None, 'right'], '', ''),
        ('image', '', [], '', [], [], [], 'https://img.example/c.png', 'chart'),
    ]


def test_item_levels():
    """Items carry their nesting level (Slack shows it as indentation), counted as `thrds.richblocks` nests: 2+ columns
    past the enclosing item. A level change is an edit; with whitespace ignored, the marker's indentation alone isn't."""
    md = '- a\n  - b\n      - c\n  - b2\n- d\n\nPara\n\n    - e'
    assert [(b.kind, b.level) for b in parse_blocks(md)] == [
        ('item', 0), ('item', 1), ('item', 2), ('item', 1), ('item', 0), ('para', 0), ('item', 0),
    ]
    [flat] = parse_blocks('- x')
    [nested] = parse_blocks('- a\n    - x')[1:]
    [spaced] = parse_blocks('    - x')
    assert (flat.key() == nested.key(), flat.key() == spaced.key(), flat.key(ws=True) == spaced.key(ws=True)) == (False, True, False)
    assert block_diff(flat, nested) == {'op': 'edit', 'kind': 'item', 'level': [0, 1], 'segs': [
        {'op': 'eq', 'type': 'text', 'text': '    - ', 'prefix': True},
        {'op': 'eq', 'type': 'text', 'text': 'x'},
    ]}
    assert block_diff(None, nested) == {'op': 'ins', 'kind': 'item', 'level': 1, 'segs': [
        {'op': 'ins', 'type': 'text', 'text': '    - ', 'prefix': True},
        {'op': 'ins', 'type': 'text', 'text': 'x'},
    ]}


def test_emoji_carry_unicode():
    assert parse_blocks('Ship it :tada:')[0].els == [
        {'type': 'text', 'text': 'Ship it '},
        {'type': 'emoji', 'name': 'tada', 'unicode': '🎉'},
    ]


def test_table_cells_rows_and_padding():
    a = parse_blocks('| name | n |\n|---|---|\n| x | 1 |\n| y | 2 |')[0]
    b = parse_blocks('|   name   | n |\n|---|---|\n| x | 1 |\n| y | 3 |\n| z | 4 |')[0]
    t = block_diff(a, b)['table']
    assert (t['cols'], [(r['op'], r['header'], [(c['op'], c['segs']) for c in r['cells']]) for r in t['rows']]) == (
        ['same', 'same'],
        [
            ('same', True, [('same', [{'op': 'eq', 'type': 'text', 'text': 'name'}]), ('same', [{'op': 'eq', 'type': 'text', 'text': 'n'}])]),
            ('same', False, [('same', [{'op': 'eq', 'type': 'text', 'text': 'x'}]), ('same', [{'op': 'eq', 'type': 'text', 'text': '1'}])]),
            ('edit', False, [
                ('same', [{'op': 'eq', 'type': 'text', 'text': 'y'}]),
                ('edit', [{'op': 'del', 'type': 'text', 'text': '2'}, {'op': 'ins', 'type': 'text', 'text': '3'}]),
            ]),
            ('ins', False, [('ins', [{'op': 'ins', 'type': 'text', 'text': 'z'}]), ('ins', [{'op': 'ins', 'type': 'text', 'text': '4'}])]),
        ],
    )


def test_whitespace_only_change_shows_only_with_ws():
    a, b = parse_blocks('one  two')[0], parse_blocks('one two')[0]
    assert (block_diff(a, b)['op'], block_diff(a, b, ws=True)['op']) == ('same', 'edit')


# --- alignment ---


def _thread(*texts: str, ids: list[tuple[str, ...]] | None = None) -> SnapThread:
    return SnapThread(slug='t', index=1, file='01-t.md', messages=[
        Message(md=t, blocks=parse_blocks(t), ids=ids[k] if ids else ()) for k, t in enumerate(texts)
    ])


def test_similar_message_is_an_edit_and_a_rewrite_is_remove_plus_add():
    d = thread_diff(
        _thread('The quick brown fox jumps over the lazy dog.', 'Second message.'),
        _thread('The quick brown fox leaps over the lazy dog.', 'Totally different words here now.'),
    )
    assert [(m['op'], m['a'], m['b']) for m in d['messages']] == [('edit', 0, 0), ('del', 1, None), ('ins', None, 1)]


# A reply that kept its opening, reworded a little and grew a lot (24 → 82 words, 20 kept): `difflib`'s ratio is 0.38,
# but 0.83 of the shorter side survives.
LENGTHENED = (
    'The garden committee met on Tuesday to review the spring plan. We agreed to order seeds next week and ask the '
    'volunteers for help.',
    'The garden committee met on Tuesday to review the spring plan. We decided to order seeds this week, and to ask the '
    'volunteers for help with planting. The order covers tomatoes, peppers, beans and squash, plus compost for the two '
    'new raised beds near the fence. Planting starts on the first Saturday in April, weather permitting, and should '
    'take most of the morning. Anyone who wants a plot this year should sign up at the library desk by the end of '
    'March.',
)
# A reply rewritten from scratch on the same topic (39 → 75 words, 4 kept).
REWRITTEN = (
    'Quick update on the garden: the committee still needs to settle the spring plan, and nobody has ordered seeds '
    'yet. If you can help on a weekend in April, please tell me soon so we can plan around it.',
    'Planting day is set for the first Saturday in April. Bring gloves, a trowel and water; we will supply seedlings, '
    'compost and tools for anyone who needs them. The committee picked tomatoes, peppers, beans and squash this year, '
    'and the two new raised beds by the fence are reserved for the school group. Plots are first come, first served, '
    'so sign up at the library desk before the end of March if you want one.',
)


def test_lengthened_message_is_an_edit_and_a_same_topic_rewrite_is_remove_plus_add():
    lengthened = thread_diff(_thread(LENGTHENED[0]), _thread(LENGTHENED[1]))
    rewritten = thread_diff(_thread(REWRITTEN[0]), _thread(REWRITTEN[1]))
    assert [(m['op'], m['a'], m['b']) for m in lengthened['messages']] == [('edit', 0, 0)]
    assert [(m['op'], m['a'], m['b']) for m in rewritten['messages']] == [('del', 0, None), ('ins', None, 0)]


def _words(n: int, start: int = 0) -> str:
    return ' '.join(f'w{k}' for k in range(start, start + n))


@pytest.mark.parametrize('a, b, score', [
    # ratio 0.5 clears the bar (4 words is under the containment floor, so only ratio can pair these)
    (_words(4), _words(4) + ' ' + _words(8, 100), 0.5),
    # all 5 of the shorter side's words survive: ratio 0.22, but containment 1.0 pairs them
    (_words(5), _words(40), 0.22),
    # all 4 survive, but 4 words is under the containment floor
    (_words(4), _words(40), None),
    # 7 of 10 survive: containment 0.7 clears the bar
    (_words(10), _words(7) + ' ' + _words(33, 100), 0.28),
    # 6 of 10: containment 0.6 doesn't, nor does ratio 0.24
    (_words(10), _words(6) + ' ' + _words(34, 100), None),
    # nothing shared; both empty is equal
    (_words(5), _words(5, 100), None),
    ('', '', 1.0),
])
def test_similarity(a: str, b: str, score: float | None):
    s = _similarity(a, b)
    assert (s if s is None else round(s, 2)) == score


def test_reordered_message_is_a_move():
    d = thread_diff(_thread('One.', 'Two.', 'Three.'), _thread('Two.', 'One.', 'Three.'))
    assert [(m['op'], m['a'], m['b'], m['moved']) for m in d['messages']] == [
        ('same', 1, 0, True), ('same', 0, 1, False), ('same', 2, 2, False),
    ]


def test_posted_ids_pair_a_reorder_plus_rewrite():
    d = thread_diff(
        _thread('Hello world.', 'Second.', ids=[('prod:1',), ('prod:2',)]),
        _thread('Something else entirely, rewritten from scratch.', 'Hello world.', ids=[('prod:2',), ('prod:1',)]),
    )
    assert [(m['op'], m['a'], m['b'], m['moved']) for m in d['messages']] == [
        ('edit', 1, 0, True), ('same', 0, 1, False),
    ]


def test_align_places_removed_items_after_their_predecessor():
    assert align(['a', 'b', 'c'], ['a', 'c'], lambda i, j: None) == [Pair(0, 0), Pair(1, None), Pair(2, 1)]


def test_sender_change():
    a = Message(md='Hi.', blocks=parse_blocks('Hi.'), sender='bot')
    b = Message(md='Hi.', blocks=parse_blocks('Hi.'), sender='@alice')
    d = message_diff(a, b)
    assert (d['op'], d['sender']) == ('edit', ['bot', '@alice'])


def _marked(segs: list[dict]) -> str:
    """Segments as one string: removals ``[-…-]``, additions ``{+…+}``."""
    return ''.join(s['text'] if s['op'] == 'eq' else f"[-{s['text']}-]" if s['op'] == 'del' else f"{{+{s['text']}+}}" for s in segs)


def test_rewritten_items_pair_for_word_highlights():
    """Items rewritten past pairing as an edit still show as removed plus added, but neighbors sharing enough words
    (`WORD_SIMILARITY`, counted without the marker) both get ``words``: what changed between them. Pairs keep their
    order, so a removed item with no counterpart (the sub-point) gets none, nor does an unrelated item."""
    a = ('- Keep this item\n'
         '- **Rate** nets out similarly for him as the rate we agreed on.\n'
         '    - It adds up to more overhead for us over the contract.\n'
         '- Unrelated old point')
    b = ('- Keep this item\n'
         '- **Rate** splits the difference: it costs us more than the rate we agreed on, and nets him less after taxes.\n'
         '- Something new entirely')
    d = message_diff(Message(md=a, blocks=parse_blocks(a), sender=None), Message(md=b, blocks=parse_blocks(b), sender=None))
    rate = '- Rate [-nets out similarly for him as -]{+splits the difference: it costs us more than +}the rate we agreed on{+, and nets him less after taxes+}.'
    assert [(blk['op'], _marked(blk['words']) if 'words' in blk else None) for blk in d['blocks']] == [
        ('same', None),
        ('del', rate),
        ('del', None),
        ('del', None),
        ('ins', rate),
        ('ins', None),
    ]
