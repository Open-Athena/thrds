"""Markdown pipe tables ↔ Slack Block Kit ``table`` blocks.

`specs/done/slack-tables.md`: a GFM pipe table in a message body goes to Slack as a ``table`` block, in place between the
``section`` blocks around it, and read-back turns the block back into a Markdown table. Slack stores a table exactly
as sent, so read-back is deterministic.

A table may have a style comment on the line directly above it, for what Markdown can't spell:

- ``<!-- table: wrap -->`` wraps every column (``is_wrapped``);
- ``<!-- table: nowrap -->`` wraps none (Slack's own default: long cells scroll sideways);
- ``<!-- table: wrap=1,3 -->`` wraps exactly those columns (1-based).

Without one, a table gets the caller's default (thrds' is ``wrap``). Alignment comes from the separator row, and cell
formatting from inline Markdown.

Read-back can spell a table only one way, so `canonical_table` is the round trip through the block: whatever
read-back can't tell apart (header bold, ``_x_`` and ``*x*``, ``:tada:`` and 🎉) collapses the same way on both
sides, and a sync converges.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

import emoji

from .richtext import render_elements

# Slack's per-table limits (`specs/done/slack-tables.md`, probe 9): rows (header included), cells per row, and code
# points of cell text.
TABLE_ROWS_LIMIT = 100
TABLE_COLUMNS_LIMIT = 20
TABLE_CHARS_LIMIT = 10_000

# A table separator line: `|---|`, `| :-- | --: |`, `---|---`, etc. GFM takes one or more dashes per cell.
TABLE_SEP_RE = re.compile(r"^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$")

# A table body line: starts with `|`, has at least one more `|`.
TABLE_BODY_RE = re.compile(r"^\s*\|.*\|\s*$")

# A table style comment, as a whole line; `_STYLE_VALUE_RE` is what it may say.
_STYLE_RE = re.compile(r"^\s*<!--\s*table:(.*?)-->\s*$")
_STYLE_VALUE_RE = re.compile(r"wrap|nowrap|wrap=\d+(?:,\d+)*")

_FENCE_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})")

# An unescaped `|`: a cell boundary. GFM splits on it even inside a code span (write `\|` there).
_PIPE_RE = re.compile(r"(?<!\\)\|")

# An empty cell. Slack rejects an empty `raw_text`, and an empty `rich_text` section looks collapsed on phones
# (probe 10), so a space.
EMPTY_CELL = {"type": "raw_text", "text": " "}


@dataclass(frozen=True)
class Table:
    """A pipe table: ``rows`` (the header first, every row the header's width) of cells holding inline Markdown, with
    ``\\|`` already read as ``|``; each column's ``aligns`` (``"left"``, ``"center"``, ``"right"`` or ``None``); and
    ``wrap``, each column's wrapping from a style comment, or ``None`` for the default."""
    rows: tuple[tuple[str, ...], ...]
    aligns: tuple[str | None, ...]
    wrap: tuple[bool, ...] | None = None

    @property
    def width(self) -> int:
        return len(self.aligns)


def _cells(line: str) -> list[str]:
    """A table row's cells: outer pipes dropped, split at unescaped pipes, trimmed, ``\\|`` read as ``|``."""
    s = line.strip()
    if s.startswith('|'):
        s = s[1:]
    if s.endswith('|') and not s.endswith('\\|'):
        s = s[:-1]
    return [c.strip().replace('\\|', '|') for c in _PIPE_RE.split(s)]


def _align(cell: str) -> str | None:
    left, right = cell.startswith(':'), cell.endswith(':')
    if left and right:
        return 'center'
    if right:
        return 'right'
    if left:
        return 'left'
    return None


def _style(line: str) -> str | None:
    """A style comment line's value (``"wrap"``, ``"nowrap"``, ``"wrap=1,3"``), or ``None`` for any other line.
    Raises on a ``<!-- table: … -->`` line saying anything else."""
    m = _STYLE_RE.match(line)
    if m is None:
        return None
    value = re.sub(r"\s+", "", m.group(1))
    if not _STYLE_VALUE_RE.fullmatch(value):
        raise ValueError(f"Table style comment {line.strip()!r}: expected `wrap`, `nowrap` or `wrap=<columns>`")
    return value


def _wraps(value: str, width: int) -> tuple[bool, ...]:
    if value == 'wrap':
        return (True,) * width
    if value == 'nowrap':
        return (False,) * width
    columns = {int(c) for c in value.removeprefix('wrap=').split(',')}
    bad = sorted(c for c in columns if not 1 <= c <= width)
    if bad:
        raise ValueError(f"Table style comment `{value}`: the table has {width} columns, so no column {bad[0]}")
    return tuple(i + 1 in columns for i in range(width))


def _is_row(line: str) -> bool:
    return bool(line.strip()) and _PIPE_RE.search(line) is not None


def _table_at(lines: list[str], i: int) -> int | None:
    """The end (exclusive) of a table whose header row is ``lines[i]``, or ``None`` if none starts there: a row with
    a pipe, then a separator row with a pipe and as many cells. Body rows run to the first line without a pipe."""
    if i + 1 >= len(lines):
        return None
    header, sep = lines[i], lines[i + 1]
    if header.startswith('    ') or not _is_row(header) or '|' not in sep or not TABLE_SEP_RE.match(sep):
        return None
    if len(_cells(header)) != len(_cells(sep)):
        return None
    j = i + 2
    while j < len(lines) and _is_row(lines[j]) and not _FENCE_RE.match(lines[j]):
        j += 1
    return j


def _parse(lines: list[str], style: str | None) -> Table:
    header = _cells(lines[0])
    width = len(header)
    aligns = tuple(_align(c) for c in _cells(lines[1]))
    rows = [header] + [_cells(line) for line in lines[2:]]
    # GFM pads a short row with empty cells and drops a long row's extras; Slack rejects uneven rows (probe 8).
    rows = [(r + [''] * width)[:width] for r in rows]
    return Table(
        rows=tuple(tuple(r) for r in rows),
        aligns=aligns,
        wrap=None if style is None else _wraps(style, width),
    )


def split_tables(body: str) -> list[str | Table]:
    """``body`` as prose segments and `Table`s, in order. A table starts at a row followed by a separator row, outside
    code fences, with an optional style comment on the line directly above; the prose lines before it in the same
    paragraph stay prose. Prose segments lose the blank lines around them (read-back joins segments with one).

    A body without tables comes back as ``[body]`` (``[]`` when empty). Raises on a malformed style comment, or one
    that isn't directly above a table (Slack would show it as text)."""
    lines = body.split('\n')
    out: list[str | Table] = []
    prose_start = 0
    fence: str | None = None
    i = 0
    while i < len(lines):
        line = lines[i]
        m = _FENCE_RE.match(line)
        if fence is not None:
            if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) and not line.strip().strip(fence[0]):
                fence = None
            i += 1
            continue
        if m:
            fence = m.group(1)
            i += 1
            continue
        style = _style(line)
        start = i + 1 if style is not None else i
        end = _table_at(lines, start)
        if end is None:
            if style is not None:
                raise ValueError(f"Table style comment {line.strip()!r} isn't directly above a table")
            i += 1
            continue
        prose = '\n'.join(lines[prose_start:i]).strip('\n')
        if prose:
            out.append(prose)
        out.append(_parse(lines[start:end], style))
        prose_start = i = end
    if not any(isinstance(s, Table) for s in out):
        return [body] if body else []
    prose = '\n'.join(lines[prose_start:]).strip('\n')
    if prose:
        out.append(prose)
    return out


def has_tables(body: str) -> bool:
    return any(isinstance(s, Table) for s in split_tables(body))


# --- inline Markdown → `rich_text` elements ---

_STYLE_KEYS = ('bold', 'italic', 'strike', 'code')

# Inline patterns, by priority: at the same position, an earlier one wins.
_INLINE: list[tuple[str, re.Pattern]] = [
    ('escape', re.compile(r"\\([!-/:-@\[-`{-~])")),
    ('code', re.compile(r"(`+)(.+?)(?<!`)\1(?!`)")),
    ('br', re.compile(r"<br\s*/?>", re.IGNORECASE)),
    ('emoji_img', re.compile(r"!\[:([a-z0-9_+\-]+):\]\([^)\s]*\)")),
    ('link', re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)")),
    ('user', re.compile(r"<@([UW][A-Z0-9]+)>")),
    ('channel', re.compile(r"<#(C[A-Z0-9]+)>")),
    ('usergroup', re.compile(r"<!subteam\^([A-Z0-9]+)>")),
    ('broadcast', re.compile(r"<!(here|channel|everyone)>")),
    ('autolink', re.compile(r"<(https?://[^\s<>]+)>")),
    ('url', re.compile(r"https?://[^\s<>]+")),
    ('emoji', re.compile(r"(?<![\w:]):([a-z0-9_+\-]+):(?![\w:])")),
    ('bold_italic', re.compile(r"\*\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*\*")),
    # Bold may hold `*italic*` pairs, and italic `**bold**` ones, so `**b *c***` closes after the `c*`.
    ('bold', re.compile(r"\*\*(?=\S)((?:[^*\n]|\*[^*\n]+\*)+?)(?<=\S)\*\*")),
    ('strike', re.compile(r"~~(?=\S)(.+?)(?<=\S)~~")),
    ('italic', re.compile(r"(?<![*\w])\*(?![*\s])((?:[^*\n]|\*\*[^*\n]+\*\*)+?)(?<!\s)\*(?![*\w])")),
    ('italic_', re.compile(r"(?<![_\w])_(?![_\s])(.+?)(?<![_\s])_(?![_\w])")),
]

_EMPHASIS = {
    'bold_italic': ('bold', 'italic'),
    'bold': ('bold',),
    'strike': ('strike',),
    'italic': ('italic',),
    'italic_': ('italic',),
}


def _style_dict(styles: frozenset[str]) -> dict:
    return {k: True for k in _STYLE_KEYS if k in styles}


def _text(s: str, styles: frozenset[str]) -> dict:
    el: dict = {'type': 'text', 'text': s}
    if styles:
        el['style'] = _style_dict(styles)
    return el


def _url_end(s: str, start: int, end: int) -> int:
    """A bare URL's end, without trailing punctuation (or a `)` it doesn't open)."""
    while end > start and s[end - 1] in '.,;:!?\'"':
        end -= 1
    while end > start and s[end - 1] == ')' and s[start:end].count(')') > s[start:end].count('('):
        end -= 1
    return end


def _inline(s: str, styles: frozenset[str], patterns: list[tuple[str, re.Pattern]] = _INLINE) -> list[dict]:
    out: list[dict] = []
    pos = 0
    while pos < len(s):
        best: tuple[str, re.Match] | None = None
        for kind, rx in patterns:
            m = rx.search(s, pos)
            if m is not None and (best is None or m.start() < best[1].start()):
                best = (kind, m)
        if best is None:
            break
        kind, m = best
        if m.start() > pos:
            out.append(_text(s[pos:m.start()], styles))
        end = m.end()
        styled = {'style': _style_dict(styles)} if styles else {}
        if kind == 'escape':
            out.append(_text(m.group(1), styles))
        elif kind == 'code':
            out.append(_text(m.group(2), styles | {'code'}))
        elif kind == 'br':
            out.append(_text('\n', styles))
        elif kind == 'emoji_img':
            out.append({'type': 'emoji', 'name': m.group(1)})
        elif kind == 'link':
            text, url = m.group(1), m.group(2)
            out.append({'type': 'link', 'url': url, **({} if text == url else {'text': text}), **styled})
        elif kind == 'user':
            out.append({'type': 'user', 'user_id': m.group(1), **styled})
        elif kind == 'channel':
            out.append({'type': 'channel', 'channel_id': m.group(1), **styled})
        elif kind == 'usergroup':
            out.append({'type': 'usergroup', 'usergroup_id': m.group(1), **styled})
        elif kind == 'broadcast':
            out.append({'type': 'broadcast', 'range': m.group(1), **styled})
        elif kind == 'autolink':
            out.append({'type': 'link', 'url': m.group(1), **styled})
        elif kind == 'url':
            end = _url_end(s, m.start(), m.end())
            out.append({'type': 'link', 'url': s[m.start():end], **styled})
        elif kind == 'emoji':
            name = m.group(1)
            # Only standard emoji: a custom one is written `![:name:](file)` in a doc, and an unknown `:x:` is text.
            if emoji.emojize(f':{name}:', language='alias') == f':{name}:':
                out.append(_text(m.group(0), styles))
            else:
                out.append({'type': 'emoji', 'name': name})
        else:
            out.extend(_inline(m.group(1), styles | set(_EMPHASIS[kind]), patterns))
        pos = end
    if pos < len(s):
        out.append(_text(s[pos:], styles))
    return out


# `_INLINE` without ``<br>``: in a message's prose (`thrds.richblocks`) a line break is a newline, and ``<br>`` is text.
_INLINE_PROSE = [(kind, rx) for kind, rx in _INLINE if kind != 'br']


def inline_elements(md: str, *, br: bool = True) -> list[dict]:
    """Inline Markdown as ``rich_text_section`` elements: ``**bold**``, ``*italic*`` / ``_italic_``, ``~~strike~~``,
    `` `code` ``, links (``[text](url)``, ``<url>``, bare URLs), ``<@U…>`` / ``<#C…>`` / ``<!here>`` mentions,
    ``:emoji:`` (standard) and ``![:name:](file)`` (custom), ``<br>`` line breaks (unless ``br`` is false) and backslash
    escapes. Adjacent text runs with the same style are merged."""
    merged: list[dict] = []
    for el in _inline(md, frozenset(), _INLINE if br else _INLINE_PROSE):
        prev = merged[-1] if merged else None
        if prev is not None and el['type'] == 'text' == prev['type'] and el.get('style') == prev.get('style'):
            merged[-1] = {**prev, 'text': prev['text'] + el['text']}
        else:
            merged.append(el)
    return merged


def _bold(el: dict) -> dict:
    if el['type'] not in ('text', 'link'):
        return el
    return {**el, 'style': {**el.get('style', {}), 'bold': True}}


def cell_block(md: str, *, header: bool = False) -> dict:
    """A cell's inline Markdown as a table cell: `EMPTY_CELL` when empty; ``raw_text`` when it has no markup (Slack
    shows ``raw_text`` literally, probe 13); else ``rich_text``. A ``header`` cell is always bold ``rich_text``: phones
    don't bold the header row themselves (probe 10)."""
    if not md.strip():
        return EMPTY_CELL
    elements = inline_elements(md.strip())
    if header:
        elements = [_bold(el) for el in elements]
    elif len(elements) == 1 and elements[0]['type'] == 'text' and 'style' not in elements[0]:
        return {'type': 'raw_text', 'text': elements[0]['text']}
    return {'type': 'rich_text', 'elements': [{'type': 'rich_text_section', 'elements': elements}]}


def _unbold(el: dict) -> dict:
    if 'elements' in el:
        return {**el, 'elements': [_unbold(c) for c in el['elements']]}
    style = el.get('style')
    if not style or not style.get('bold'):
        return el
    return {**el, 'style': {k: v for k, v in style.items() if k != 'bold'}}


# What `_literal` backslash-escapes: every character an `_INLINE` pattern can start with.
_LITERAL_RE = re.compile(r"([\\`*_~\[<:])")


def _literal(text: str) -> str:
    """``raw_text`` as Markdown that lifts back to the same ``raw_text``: verbatim, unless it would parse as markup
    (Slack showed it literally, probe 13), then with `_LITERAL_RE`'s characters escaped."""
    if inline_elements(text) in ([], [{'type': 'text', 'text': text}]):
        return text
    return _LITERAL_RE.sub(r'\\\1', text)


def cell_markdown(cell: dict, *, header: bool = False) -> str:
    """A table cell as inline Markdown (``|`` not yet escaped): ``raw_text`` verbatim (escaped where it would read as
    markup), ``rich_text`` rendered like a message's, line breaks as ``<br>``, and a whitespace-only cell empty. A
    ``header`` cell loses its bold (see `cell_block`)."""
    if cell.get('type') == 'raw_text':
        md = _literal(cell.get('text', '').strip())
    elif cell.get('type') == 'rich_text':
        elements = cell.get('elements', [])
        md = render_elements([_unbold(el) for el in elements] if header else elements)
    else:
        md = cell.get('text', '')
    return md.strip().replace('\n', '<br>')


def _cell_chars(cell: dict) -> int:
    """A cell's share of `TABLE_CHARS_LIMIT`. For ``rich_text``, its text runs, and links without text, mentions and
    emoji by URL / id / name (what Slack counts there is unprobed)."""
    if cell.get('type') != 'rich_text':
        return len(cell.get('text', ''))

    def count(el: dict) -> int:
        if 'elements' in el:
            return sum(count(c) for c in el['elements'])
        return len(
            el.get('text') or el.get('url') or el.get('name') or el.get('user_id') or el.get('channel_id')
            or el.get('usergroup_id') or el.get('range') or ''
        )
    return count(cell)


def table_limit_error(block: dict) -> str | None:
    """Why Slack would reject a ``table`` block's size (probe 9), as ``"has … over Slack's …"``, or ``None``."""
    rows = block.get('rows') or []
    if len(rows) > TABLE_ROWS_LIMIT:
        return f"has {len(rows)} rows, over Slack's {TABLE_ROWS_LIMIT} per table"
    width = max((len(r) for r in rows), default=0)
    if width > TABLE_COLUMNS_LIMIT:
        return f"has {width} columns, over Slack's {TABLE_COLUMNS_LIMIT} per table"
    chars = sum(_cell_chars(c) for r in rows for c in r)
    if chars > TABLE_CHARS_LIMIT:
        return f"has {chars:,} characters of cell text, over Slack's {TABLE_CHARS_LIMIT:,} per table"
    return None


def table_block(
    rows: list[list[str]],
    *,
    aligns: list[str | None] | None = None,
    wrap: bool | list[bool] = True,
    name: str = 'Table',
) -> dict:
    """A ``table`` block from cells of inline Markdown, the first row the header. ``aligns`` and a ``wrap`` list are
    per column (shorter lists leave the rest default); ``wrap=True`` / ``False`` applies to every column. Raises on
    uneven rows (Slack rejects them, probe 8) and past Slack's per-table limits, naming the table ``name``."""
    width = len(rows[0]) if rows else 0
    if any(len(r) != width for r in rows):
        raise ValueError(f"{name} rows have {sorted({len(r) for r in rows})} cells; Slack needs every row the same width")
    aligns = list(aligns or [])
    wraps = [wrap] * width if isinstance(wrap, bool) else list(wrap)
    settings = []
    for i in range(width):
        s: dict = {}
        a = aligns[i] if i < len(aligns) else None
        if a is not None:
            s['align'] = a
        if i < len(wraps) and wraps[i]:
            s['is_wrapped'] = True
        settings.append(s)
    # `{}` skips a column (`null` is rejected, probe 9); trailing ones can go.
    while settings and not settings[-1]:
        settings.pop()
    block: dict = {
        'type': 'table',
        'rows': [[cell_block(c, header=i == 0) for c in row] for i, row in enumerate(rows)],
    }
    if settings:
        block['column_settings'] = settings
    error = table_limit_error(block)
    if error is not None:
        raise ValueError(f"{name} {error}")
    return block


def to_block(table: Table, *, wrap: bool = True, name: str = 'Table') -> dict:
    """``table`` as a ``table`` block; its own style comment wins over the ``wrap`` default."""
    return table_block(
        [list(r) for r in table.rows],
        aligns=list(table.aligns),
        wrap=list(table.wrap) if table.wrap is not None else wrap,
        name=name,
    )


def from_block(block: dict) -> Table:
    """A ``table`` block as a `Table`: cells as inline Markdown, ``column_settings`` as aligns and wrapping. A ragged
    row is padded."""
    rows = block.get('rows') or []
    width = max((len(r) for r in rows), default=0)
    cells = tuple(
        tuple(cell_markdown(c, header=i == 0) for c in row) + ('',) * (width - len(row))
        for i, row in enumerate(rows)
    )
    settings = [s or {} for s in block.get('column_settings') or []]
    settings += [{}] * (width - len(settings))
    return Table(
        rows=cells,
        aligns=tuple(s.get('align') for s in settings[:width]),
        wrap=tuple(bool(s.get('is_wrapped')) for s in settings[:width]),
    )


def style_comment(wrap: tuple[bool, ...] | None, default: bool = True) -> str | None:
    """The style comment for a table's wrapping, or ``None`` when it's the ``default`` everywhere."""
    if wrap is None or all(w == default for w in wrap):
        return None
    if all(wrap):
        value = 'wrap'
    elif not any(wrap):
        value = 'nowrap'
    else:
        value = 'wrap=' + ','.join(str(i + 1) for i, w in enumerate(wrap) if w)
    return f'<!-- table: {value} -->'


_SEPARATORS = {None: '---', 'left': ':---', 'center': ':---:', 'right': '---:'}


def table_markdown(table: Table, *, wrap: bool = True, comment: bool = True) -> str:
    """``table`` as Markdown: outer pipes, one space around each cell, ``|`` escaped, and (with ``comment``) the style
    comment when its wrapping differs from the ``wrap`` default."""
    def row(cells: tuple[str, ...]) -> str:
        return '| ' + ' | '.join(c.replace('|', '\\|') for c in cells) + ' |'
    lines = []
    style = style_comment(table.wrap, wrap) if comment else None
    if style is not None:
        lines.append(style)
    lines.append(row(table.rows[0]))
    lines.append('| ' + ' | '.join(_SEPARATORS[a] for a in table.aligns) + ' |')
    lines.extend(row(r) for r in table.rows[1:])
    return '\n'.join(lines)


def canonical_table(table: Table, *, wrap: bool = True) -> str:
    """``table`` as read-back would write it after a post: the round trip through its block."""
    return table_markdown(from_block(to_block(table, wrap=wrap)), wrap=wrap)


def canonical(body: str, *, wrap: bool = True) -> str:
    """``body`` with each table in `canonical_table` form and segments joined by a blank line, as read-back joins
    them. A body without tables comes back unchanged."""
    segments = split_tables(body)
    if not any(isinstance(s, Table) for s in segments):
        return body
    return '\n\n'.join(canonical_table(s, wrap=wrap) if isinstance(s, Table) else s for s in segments)
