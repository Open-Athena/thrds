"""Markdown pipe tables ↔ Slack ``table`` blocks (`thrds.tableblock`, `specs/done/slack-tables.md`)."""
from __future__ import annotations

import pytest

from thrds.tableblock import (
    EMPTY_CELL,
    Table,
    canonical,
    canonical_table,
    cell_block,
    cell_markdown,
    from_block,
    inline_elements,
    split_tables,
    table_block,
    table_markdown,
    to_block,
)


def raw(text: str) -> dict:
    return {'type': 'raw_text', 'text': text}


def rich(*elements: dict) -> dict:
    return {'type': 'rich_text', 'elements': [{'type': 'rich_text_section', 'elements': list(elements)}]}


def text(s: str, **style: bool) -> dict:
    return {'type': 'text', 'text': s, **({'style': style} if style else {})}


def head(s: str) -> dict:
    return rich(text(s, bold=True))


T = Table(rows=(('a', 'b'), ('1', '2')), aligns=(None, None))


# --- split_tables ---

def test_split_mid_message():
    body = 'Intro:\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter.'
    assert split_tables(body) == ['Intro:', T, 'After.']


def test_split_table_alone_and_at_the_edges():
    table = '| a | b |\n| --- | --- |\n| 1 | 2 |'
    assert split_tables(table) == [T]
    assert split_tables(f'{table}\n\nAfter.') == [T, 'After.']
    assert split_tables(f'Before.\n\n{table}') == ['Before.', T]


def test_split_without_tables_is_the_body():
    body = 'One.\n\n\nTwo | three\n\n- x'
    assert split_tables(body) == [body]
    assert split_tables('') == []


def test_split_table_right_after_a_line_of_prose():
    # GFM: the line before the header row stays a paragraph.
    assert split_tables('## Results\n| a | b |\n|---|---|\n| 1 | 2 |') == ['## Results', T]


def test_split_ends_a_table_at_a_line_without_a_pipe():
    assert split_tables('| a | b |\n|---|---|\n| 1 | 2 |\nAfter.') == [T, 'After.']


def test_split_leaves_tables_in_code_fences():
    body = '```\n| a | b |\n| --- | --- |\n| 1 | 2 |\n```\n\n~~~~md\n| a | b |\n|---|---|\n~~~~'
    assert split_tables(body) == [body]


def test_split_after_a_code_fence():
    body = '```\nx\n\ny\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |'
    assert split_tables(body) == ['```\nx\n\ny\n```', T]


def test_split_without_outer_pipes_and_with_short_separators():
    assert split_tables('a | b\n-|-\n1 | 2') == [T]


def test_split_alignment():
    [t] = split_tables('| a | b | c | d |\n| :--- | :-: | --: | - |')
    assert t == Table(rows=(('a', 'b', 'c', 'd'),), aligns=('left', 'center', 'right', None))


def test_split_escaped_pipes_and_empty_cells():
    [t] = split_tables('| a | b |\n|---|---|\n| `x\\|y` |  |\n| p\\|q | r |')
    assert t.rows == (('a', 'b'), ('`x|y`', ''), ('p|q', 'r'))


def test_split_pads_and_cuts_ragged_rows():
    [t] = split_tables('| a | b | c |\n|---|---|---|\n| 1 |\n| 1 | 2 | 3 | 4 |')
    assert t.rows == (('a', 'b', 'c'), ('1', '', ''), ('1', '2', '3'))


def test_split_needs_a_separator_as_wide_as_the_header():
    body = '| a | b |\n|---|\n| 1 | 2 |'
    assert split_tables(body) == [body]


def test_split_needs_a_pipe_in_the_separator():
    # `---` under a line is a setext heading, not a one-column table.
    body = '| a |\n---'
    assert split_tables(body) == [body]


def test_split_style_comments():
    rows = '| a | b | c |\n|---|---|---|'
    assert [split_tables(f'<!-- table: {v} -->\n{rows}')[0].wrap for v in ('wrap', 'nowrap', 'wrap=1,3', ' wrap = 2 ')] == [
        (True, True, True),
        (False, False, False),
        (True, False, True),
        (False, True, False),
    ]
    assert split_tables(f'Intro.\n\n<!-- table: nowrap -->\n{rows}') == [
        'Intro.',
        Table(rows=(('a', 'b', 'c'),), aligns=(None, None, None), wrap=(False, False, False)),
    ]


def test_split_style_comment_errors():
    rows = '| a | b |\n|---|---|'
    with pytest.raises(ValueError) as e:
        split_tables(f'<!-- table: wide -->\n{rows}')
    assert str(e.value) == "Table style comment '<!-- table: wide -->': expected `wrap`, `nowrap` or `wrap=<columns>`"
    with pytest.raises(ValueError) as e:
        split_tables(f'<!-- table: wrap=3 -->\n{rows}')
    assert str(e.value) == 'Table style comment `wrap=3`: the table has 2 columns, so no column 3'
    with pytest.raises(ValueError) as e:
        split_tables(f'<!-- table: wrap -->\n\n{rows}')
    assert str(e.value) == "Table style comment '<!-- table: wrap -->' isn't directly above a table"


# --- inline Markdown → rich_text elements ---

def test_inline_plain():
    assert inline_elements('2 * 3 * 4, snake_case and :not_an_emoji_x:') == [text('2 * 3 * 4, snake_case and :not_an_emoji_x:')]


def test_inline_emphasis():
    assert inline_elements('**b** *i* _i_ ~~s~~ ***bi*** `c`') == [
        text('b', bold=True), text(' '),
        text('i', italic=True), text(' '),
        text('i', italic=True), text(' '),
        text('s', strike=True), text(' '),
        text('bi', bold=True, italic=True), text(' '),
        text('c', code=True),
    ]


def test_inline_nested_emphasis():
    assert inline_elements('a **b *c*** d') == [text('a '), text('b ', bold=True), text('c', bold=True, italic=True), text(' d')]
    assert inline_elements('*a **b***') == [text('a ', italic=True), text('b', bold=True, italic=True)]


def test_inline_code_hides_markup():
    assert inline_elements('`**x** <@U1>`') == [text('**x** <@U1>', code=True)]


def test_inline_links_and_mentions():
    assert inline_elements('[#1](https://e.com/1) <https://e.com/2> https://e.com/3). <@U12> <#C34> <!here> <!subteam^S56>') == [
        {'type': 'link', 'url': 'https://e.com/1', 'text': '#1'},
        text(' '),
        {'type': 'link', 'url': 'https://e.com/2'},
        text(' '),
        {'type': 'link', 'url': 'https://e.com/3'},
        text('). '),
        {'type': 'user', 'user_id': 'U12'},
        text(' '),
        {'type': 'channel', 'channel_id': 'C34'},
        text(' '),
        {'type': 'broadcast', 'range': 'here'},
        text(' '),
        {'type': 'usergroup', 'usergroup_id': 'S56'},
    ]


def test_inline_styled_link():
    assert inline_elements('**[x](https://e.com)**') == [{'type': 'link', 'url': 'https://e.com', 'text': 'x', 'style': {'bold': True}}]


def test_inline_emoji_breaks_and_escapes():
    assert inline_elements(':tada: ![:party_parrot:](party_parrot.gif) a<br>b \\*not\\*') == [
        {'type': 'emoji', 'name': 'tada'},
        text(' '),
        {'type': 'emoji', 'name': 'party_parrot'},
        text(' a\nb *not*'),
    ]


# --- cells ---

def test_cell_block():
    assert [cell_block(c) for c in ('Amy', '', '  ', 'a<br>b', '**x**')] == [
        raw('Amy'),
        EMPTY_CELL,
        EMPTY_CELL,
        raw('a\nb'),
        rich(text('x', bold=True)),
    ]


def test_header_cells_are_bold_rich_text():
    assert [cell_block(c, header=True) for c in ('Work', '*Owner*', '[x](https://e.com)', ':tada:', '')] == [
        head('Work'),
        rich(text('Owner', bold=True, italic=True)),
        rich({'type': 'link', 'url': 'https://e.com', 'text': 'x', 'style': {'bold': True}}),
        rich({'type': 'emoji', 'name': 'tada'}),
        EMPTY_CELL,
    ]


def test_cell_markdown():
    assert [cell_markdown(c) for c in (
        raw('a|b'),
        raw(' '),
        raw('x\ny'),
        rich(),
        rich(text('10k', bold=True), text(' envs')),
        rich({'type': 'emoji', 'name': 'tada'}, text(' &amp; '), {'type': 'user', 'user_id': 'U1'}),
    )] == ['a|b', '', 'x<br>y', '', '**10k** envs', '🎉 & <@U1>']


def test_header_cell_markdown_drops_bold():
    assert [cell_markdown(c, header=True) for c in (head('Work'), rich(text('A', bold=True, italic=True)), raw('B'))] == ['Work', '*A*', 'B']


# --- blocks ---

def test_to_block():
    [t] = split_tables('| Work | Owner | Issue |\n| :--- | --- | ---: |\n| Validate **10k** envs | Amy |  |')
    assert to_block(t) == {
        'type': 'table',
        'rows': [
            [head('Work'), head('Owner'), head('Issue')],
            [rich(text('Validate '), text('10k', bold=True), text(' envs')), raw('Amy'), EMPTY_CELL],
        ],
        'column_settings': [
            {'align': 'left', 'is_wrapped': True},
            {'is_wrapped': True},
            {'align': 'right', 'is_wrapped': True},
        ],
    }


def test_to_block_column_settings_skip_and_trim():
    [t] = split_tables('| a | b | c |\n| :-- | --- | --- |')
    assert to_block(t, wrap=False)['column_settings'] == [{'align': 'left'}]
    [t] = split_tables('<!-- table: wrap=3 -->\n| a | b | c |\n| --- | --- | --- |')
    assert to_block(t)['column_settings'] == [{}, {}, {'is_wrapped': True}]
    [t] = split_tables('| a | b |\n| --- | --- |')
    assert 'column_settings' not in to_block(t, wrap=False)


def test_table_block_limits():
    with pytest.raises(ValueError) as e:
        table_block([['h']] + [['x']] * 100)
    assert str(e.value) == "Table has 101 rows, over Slack's 100 per table"
    with pytest.raises(ValueError) as e:
        table_block([['h'] * 21], name='Table 2')
    assert str(e.value) == "Table 2 has 21 columns, over Slack's 20 per table"
    with pytest.raises(ValueError) as e:
        table_block([['a', 'b'], ['1']])
    assert str(e.value) == 'Table rows have [1, 2] cells; Slack needs every row the same width'


def test_table_block_counts_code_points():
    # Exactly 10,000 code points is fine, whatever their UTF-8 / UTF-16 size (P09c, P09f, P09g).
    assert len(table_block([['é' * 100]] * 100)['rows']) == 100
    assert len(table_block([['😀' * 100]] * 100)['rows']) == 100
    with pytest.raises(ValueError) as e:
        table_block([['é' * 100]] * 99 + [['é' * 101]])
    assert str(e.value) == "Table has 10,001 characters of cell text, over Slack's 10,000 per table"


def test_from_block():
    block = {
        'type': 'table',
        'block_id': 'K3drO',
        'rows': [[head('a'), raw('b'), raw('c')], [raw('1|2'), rich(), raw('3')], [raw('x')]],
        'column_settings': [{'align': 'center', 'is_wrapped': True}, {}],
    }
    assert from_block(block) == Table(
        rows=(('a', 'b', 'c'), ('1|2', '', '3'), ('x', '', '')),
        aligns=('center', None, None),
        wrap=(True, False, False),
    )


def test_table_markdown():
    t = Table(rows=(('a', 'b'), ('1|2', ''), ('x', 'y')), aligns=('left', 'right'), wrap=(True, True))
    assert table_markdown(t) == '| a | b |\n| :--- | ---: |\n| 1\\|2 |  |\n| x | y |'
    assert table_markdown(t, wrap=False) == '<!-- table: wrap -->\n| a | b |\n| :--- | ---: |\n| 1\\|2 |  |\n| x | y |'
    assert table_markdown(t, wrap=False, comment=False) == '| a | b |\n| :--- | ---: |\n| 1\\|2 |  |\n| x | y |'
    assert [table_markdown(Table(rows=(('a', 'b', 'c'),), aligns=(None,) * 3, wrap=w)).split('\n')[0] for w in (
        (False, False, False),
        (True, False, True),
        None,
    )] == ['<!-- table: nowrap -->', '<!-- table: wrap=1,3 -->', '| a | b | c |']


# --- canonical form ---

def test_canonical_table():
    [t] = split_tables('a|b\n:-|-\n**1**|_two_ :tada:\n3|')
    assert canonical_table(t) == '| a | b |\n| :--- | --- |\n| **1** | *two* 🎉 |\n| 3 |  |'
    [t] = split_tables('| **Work** | *Who* |\n|---|---|')
    assert canonical_table(t) == '| Work | *Who* |\n| --- | --- |'


def test_canonical_body():
    body = 'Intro.\n\n\n<!-- table: wrap -->\n|a|b|\n|-|-|\n|1|2|\nAfter.'
    assert canonical(body) == 'Intro.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter.'
    assert canonical(body, wrap=False) == 'Intro.\n\n<!-- table: wrap -->\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter.'
    assert canonical('No tables,\n\n\njust | pipes.') == 'No tables,\n\n\njust | pipes.'


@pytest.mark.parametrize('body', [
    '| a | b |\n|---|---|\n| **x *y*** | ~~z~~ `c\\|d` |',
    '|h|\n|-|\n| *a **b*** |',
    '| x |\n|:-:|\n| \\*lit\\* [l](https://e.com) https://e.com/a_b_c <@U1> |',
    '<!-- table: wrap=2 -->\n| a | b | c |\n|--|--|--|\n| 1<br>2 |  | :+1: |',
])
def test_canonical_is_idempotent(body):
    once = canonical(body)
    assert canonical(once) == once


def test_raw_text_reads_back_as_itself():
    # Slack shows `raw_text` literally (probe 13), so read-back escapes what would lift as markup.
    cells = ['*not bold*', '<@U1>', ':tada:', 'https://e.com/3', '<br>', 'a\\*', '&amp; & < >', 'line1\nline2', '10:30']
    assert [cell_markdown(raw(c)) for c in cells] == [
        '\\*not bold\\*', '\\<@U1>', '\\:tada\\:', 'https\\://e.com/3', '\\<br>', 'a\\\\\\*', '&amp; & < >', 'line1<br>line2', '10:30',
    ]
    assert [cell_block(cell_markdown(raw(c))) for c in cells] == [raw(c) for c in cells]
