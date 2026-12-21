"""Markdown → ``rich_text`` for messages with lists (`thrds.richblocks`, `specs/done/slack-rich-text-lists.md`).

The round trip (`canonical`: the block read back by `thrds.richtext.render_elements`) is the identity on the local
dialect, and other spellings converge to it in one step.
"""
from __future__ import annotations

import pytest

from thrds.richblocks import canonical, elements, has_list


def text(s: str, **style) -> dict:
    return {'type': 'text', 'text': s, **({'style': style} if style else {})}


def sec(*leaves: dict) -> dict:
    return {'type': 'rich_text_section', 'elements': list(leaves)}


def lst(*items: list[dict], style: str = 'bullet', indent: int = 0, offset: int = 0) -> dict:
    el = {'type': 'rich_text_list', 'style': style, 'elements': [sec(*leaves) for leaves in items]}
    if indent:
        el['indent'] = indent
    if offset:
        el['offset'] = offset
    return el


IDENTITY = {
    'flat': '- one\n- two\n- three',
    'nested': 'Plan:\n- one\n    - two\n        - three\n    - two b\n- four',
    'ordered-offset': '3. three\n4. four',
    'ordered-across-nesting': '1. one\n2. two\n    - nested\n3. three',
    'mixed': '1. first\n    - a bullet\n        1. deeper\n2. second\n- a bullet list after',
    'lists-of-two-kinds': '- a\n- b\n\n1. one\n2. two',
    'inline': '- **bold**, *italic*, ~~strike~~ and `code`\n- [a link](https://example.com/a?b=1&c=2), <@U123> and 🎉',
    'paragraphs': 'Intro line\nsecond line\n\n- a\n- b\n\nOutro.',
    'tight-intro': 'Intro:\n- a',
    'lazy-continuation': '- a\ncontinued\n- b',
    'quote': '- a\n\n> quoted **bold**\n> second\n\nAfter.',
    'fence': 'Before\n\n```python\nx = 1\n\nprint(x)\n```\n\n- a\n- b\n\n```\nplain\n```\nEnd.',
    'list-then-fence': '- a\n```\ncode\n```',
    'task-text': '- [ ] open\n- [x] done',
    'ordered-text-line': 'Text\n2024. was a year\n- item',
    'starts-nested': '    - a note under the item before a table\n- next',
    'starts-two-deep': '        - deep\n    - mid\n- top',
}


@pytest.mark.parametrize('md', IDENTITY.values(), ids=IDENTITY.keys())
def test_canonical_is_the_identity_on_the_local_dialect(md):
    assert canonical(md) == md


CONVERGE = {
    'markers': ('* a\n+ b', '- a\n- b'),
    'two-space-nesting': ('- a\n  - b\n    - c\n- d', '- a\n    - b\n        - c\n- d'),
    'loose-list': ('- a\n\n- b', '- a\n- b'),
    'lazy-numbering': ('1. a\n1. b\n1. c', '1. a\n2. b\n3. c'),
    'paren-numbers': ('1) a\n2) b', '1. a\n2. b'),
    'tilde-fence': ('- a\n\n~~~\nx\n~~~', '- a\n\n```\nx\n```'),
    'emoji-shortcode': ('- :tada: and :not_an_emoji_x:', '- 🎉 and :not_an_emoji_x:'),
    'underscore-italic': ('- _it_', '- *it*'),
    'quote-without-space': ('- a\n\n>q', '- a\n\n> q'),
    'paragraph-after-quote': ('> q\nnext', '> q\n\nnext'),
}


@pytest.mark.parametrize('md,expected', CONVERGE.values(), ids=CONVERGE.keys())
def test_other_spellings_converge_in_one_step(md, expected):
    assert (canonical(md), canonical(expected)) == (expected, expected)


def test_nested_elements():
    """Nesting is siblings with ``indent``, as Slack stores it; an ordered list continues its count past a nested one."""
    assert elements('Plan:\n- one\n    - **two**\n        - three\n- four\n\n1. a\n    - b\n2. c') == [
        sec(text('Plan:')),
        lst([text('one')]),
        lst([text('two', bold=True)], indent=1),
        lst([text('three')], indent=2),
        lst([text('four')]),
        sec(text('\n\n')),
        lst([text('a')], style='ordered'),
        lst([text('b')], indent=1),
        lst([text('c')], style='ordered', offset=1),
    ]


def test_a_list_starting_indented_keeps_its_depth():
    """Prose after a table can open with an item nested under one before the table (the composer stores it as a list
    with ``indent: 1``); with no item above it, its depth counts from column 0, 4 columns per level, as read-back
    writes it."""
    assert elements('    - note\n- next') == [lst([text('note')], indent=1), lst([text('next')])]
    assert elements('  - two-space note\n- next') == [lst([text('two-space note')], indent=1), lst([text('next')])]


def test_quote_and_fence_elements():
    assert elements('- a\n\n> q **b**\n\n```sh\nls\n```\nend') == [
        lst([text('a')]),
        sec(text('\n\n')),
        {'type': 'rich_text_quote', 'elements': [text('q '), text('b', bold=True)]},
        sec(text('\n\n')),
        {'type': 'rich_text_preformatted', 'elements': [text('ls')], 'language': 'sh'},
        sec(text('\nend')),
    ]


def test_br_stays_text_in_prose():
    assert elements('- a<br>b') == [lst([text('a<br>b')])]


@pytest.mark.parametrize('md,expected', [
    ('- a', True),
    ('Intro:\n1. a', True),
    ('```\n- a\n```', False),
    ('a - b\n*italic* x\n-no-space', False),
    ('Text\n2024. was a year', False),
    ('2024. starts the message', True),
    ('', False),
])
def test_has_list(md, expected):
    assert has_list(md) == expected
