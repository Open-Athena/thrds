"""Markdown → a Slack ``rich_text`` block, for messages with lists (`specs/done/slack-rich-text-lists.md`).

Slack shows a ``- item`` line in a ``section``'s mrkdwn as a literal hyphen. Real bullets (``•``, then ``◦`` nested)
come only from ``rich_text_list`` elements, which is what Slack's composer sends. So a message with a Markdown list
sends each prose segment (the text between its tables) as one ``rich_text`` block:

- a run of list items becomes ``rich_text_list`` elements, one per run of items at the same depth and style. A
  nested list is a sibling with ``indent: n``, as Slack stores them (`thrds.richtext`). An ordered list starts at its
  first item's number (``offset``), and continues its count after a nested list, as Markdown does;
- a ``>`` quote becomes ``rich_text_quote``, a fenced block ``rich_text_preformatted``, and the paragraphs between them
  ``rich_text_section``s, so a message doesn't switch between ``section`` and ``rich_text`` halfway through.

Inline Markdown becomes leaf elements through `thrds.tableblock.inline_elements`, as in table cells.

**Read-back is the spec.** `thrds.richtext.render_elements` turns the block back into Markdown, and `canonical` is that
round trip: what a body reads back as after a push. It's the identity on the local dialect (``- `` items, 4 spaces per
nesting level, ordered items numbered in sequence); other spellings (``*`` / ``+`` markers, 2-space nesting, a blank
line between items, ``~~~`` fences) converge to it on the first sync, as do backslash escapes (``\\*`` reads back as
``*``).
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from itertools import groupby

from .richtext import render_elements
from .tableblock import inline_elements

# Escape hatch: `0` / `false` / `no` sends lists as ``section`` mrkdwn again (literal hyphens), in case a client or a
# limit misbehaves with ``rich_text``. `thrds.slack.SlackClient`'s ``rich_lists`` defaults to it.
RICH_LISTS_ENV = 'THRDS_RICH_LISTS'


def rich_lists_enabled() -> bool:
    return os.environ.get(RICH_LISTS_ENV, '1').lower() not in ('0', 'false', 'no')


# A list item: indentation, then a `-` / `*` / `+` marker or a number with `.` / `)`, a space, and some text.
_ITEM_RE = re.compile(r'^([ \t]*)(?:([-*+])|(\d{1,9})[.)])[ \t]+(\S.*)$')
_FENCE_RE = re.compile(r'^ {0,3}(`{3,}|~{3,})(.*)$')
_QUOTE_RE = re.compile(r'^ {0,3}> ?(.*)$')


@dataclass
class _Item:
    level: int
    ordered: bool
    number: int
    text: str


def _indent(s: str) -> int:
    return len(s.expandtabs(4))


def _closes(line: str, fence: str) -> bool:
    m = _FENCE_RE.match(line)
    return m is not None and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) and not line.strip().strip(fence[0])


def _starts_list(line: str, para: list[str]) -> bool:
    """Whether ``line`` starts a list. An ordered item interrupts a paragraph only when it's numbered 1, as in
    CommonMark, so a wrapped line like ``2024. was the year`` stays text."""
    m = _ITEM_RE.match(line)
    if m is None:
        return False
    if m.group(3) is None or int(m.group(3)) == 1:
        return True
    return not para or not para[-1].strip()


def _list_run(lines: list[str], i: int) -> tuple[list[_Item], int]:
    """The list starting at ``lines[i]``: its items, and the index after it.

    A non-blank line that starts no other block continues the item above it (a lazy continuation, as in Markdown), and
    a blank line ends the list unless the next non-blank line is an item of it: a top-level item with the other kind
    of marker starts a new list, as in Markdown. Depth comes from indentation: 2 or more columns past the enclosing
    item's marker nests one level. A list that opens indented (prose after a table, continuing a list from before it)
    has no item above it, so its depth counts from column 0, one level per 4 columns, as read-back writes it."""
    items: list[_Item] = []
    stack: list[int] = []
    top_ordered = False
    while i < len(lines):
        line = lines[i]
        m = _ITEM_RE.match(line)
        if m is not None:
            indent = _indent(m.group(1))
            if not items and indent >= 2:
                stack = list(range(0, indent - 1, 4))
            while stack and indent < stack[-1]:
                stack.pop()
            if not stack or indent >= stack[-1] + 2:
                stack.append(indent)
            items.append(_Item(
                level=len(stack) - 1,
                ordered=m.group(2) is None,
                number=int(m.group(3) or 1),
                text=m.group(4).rstrip(),
            ))
            if len(stack) == 1:
                top_ordered = m.group(2) is None
            i += 1
        elif not line.strip():
            j = i
            while j < len(lines) and not lines[j].strip():
                j += 1
            nxt = _ITEM_RE.match(lines[j]) if j < len(lines) else None
            if nxt is None or (_indent(nxt.group(1)) < stack[0] + 2 and (nxt.group(2) is None) != top_ordered):
                break
            i = j
        elif _FENCE_RE.match(line) or _QUOTE_RE.match(line):
            break
        else:
            items[-1].text += '\n' + line.strip()
            i += 1
    return items, i


def _numbered(items: list[_Item]) -> list[_Item]:
    """``items`` with ordered ones numbered as Markdown shows them: a list starts at its first item's number and counts
    up from there, across lists nested under its items, until a shallower item or a change of style ends it."""
    counts: dict[int, tuple[bool, int]] = {}
    out = []
    for it in items:
        for level in [k for k in counts if k > it.level]:
            del counts[level]
        prev = counts.get(it.level)
        number = prev[1] if prev is not None and prev[0] == it.ordered else it.number
        counts[it.level] = (it.ordered, number + 1)
        out.append(_Item(it.level, it.ordered, number, it.text))
    return out


def _list_elements(items: list[_Item]) -> list[dict]:
    out = []
    for (level, ordered), group in groupby(_numbered(items), key=lambda it: (it.level, it.ordered)):
        group = list(group)
        el: dict = {
            'type': 'rich_text_list',
            'style': 'ordered' if ordered else 'bullet',
            'elements': [{'type': 'rich_text_section', 'elements': inline_elements(it.text, br=False)} for it in group],
        }
        if level:
            el['indent'] = level
        if ordered and group[0].number != 1:
            el['offset'] = group[0].number - 1
        out.append(el)
    return out


def _tokens(md: str) -> list[tuple[str, object]]:
    """``md`` as ``(kind, value)`` blocks in order: ``para`` (its lines, blank ones included), ``list`` (`_Item`s),
    ``quote`` (its lines, ``>`` removed) and ``pre`` (a fenced block's language, or ``''``, and content)."""
    lines = md.split('\n')
    out: list[tuple[str, object]] = []
    para: list[str] = []

    def flush() -> None:
        if para:
            out.append(('para', para.copy()))
            para.clear()

    i = 0
    while i < len(lines):
        line = lines[i]
        m = _FENCE_RE.match(line)
        if m is not None:
            flush()
            fence = m.group(1)
            info = m.group(2).split()
            j = i + 1
            while j < len(lines) and not _closes(lines[j], fence):
                j += 1
            out.append(('pre', (info[0] if info else '', '\n'.join(lines[i + 1:j]))))
            i = j + 1
        elif _QUOTE_RE.match(line):
            flush()
            quoted = []
            while i < len(lines) and (q := _QUOTE_RE.match(lines[i])) is not None:
                quoted.append(q.group(1))
                i += 1
            out.append(('quote', quoted))
        elif _starts_list(line, para):
            flush()
            items, i = _list_run(lines, i)
            out.append(('list', items))
        else:
            para.append(line)
            i += 1
    flush()
    return out


def has_list(md: str) -> bool:
    """Whether ``md`` has a Markdown list outside its code fences: what makes a message go out as ``rich_text``."""
    return any(kind == 'list' for kind, _ in _tokens(md))


def _section(lines: list[str], prev: str | None, followed: bool) -> str | None:
    """A paragraph run's ``rich_text_section`` text, spaced for `render_elements`, or ``None`` for nothing.

    That renderer puts a line break before a list, quote or fence the text doesn't already end with, and a blank line
    between a list or quote and the text after it, dropping the text's own leading newlines. So: leading blank lines
    go, except after a fence (where the text must break the line itself); a blank line before the next block is kept
    as a trailing ``\\n\\n``; and blank lines alone between two blocks are a ``\\n\\n`` section, which the renderer
    reads as a blank line (Slack's own line break there is a lone ``\\n``)."""
    lead = 0
    while lead < len(lines) and not lines[lead].strip():
        lead += 1
    trail = 0
    while trail < len(lines) - lead and not lines[len(lines) - 1 - trail].strip():
        trail += 1
    core = lines[lead:len(lines) - trail]
    after_fence = prev == 'rich_text_preformatted'
    if not core:
        return '\n\n' if prev is not None and followed else None
    text = '\n'.join(core)
    if after_fence:
        text = ('\n\n' if lead else '\n') + text
    if followed and trail:
        text += '\n\n'
    return text


def elements(md: str) -> list[dict]:
    """``md`` as a ``rich_text`` block's elements."""
    tokens = _tokens(md)
    out: list[dict] = []
    for n, (kind, value) in enumerate(tokens):
        if kind == 'list':
            out.extend(_list_elements(value))
        elif kind == 'quote':
            leaves = inline_elements('\n'.join(value), br=False)
            if leaves:
                out.append({'type': 'rich_text_quote', 'elements': leaves})
        elif kind == 'pre':
            language, code = value
            el = {'type': 'rich_text_preformatted', 'elements': [{'type': 'text', 'text': code}] if code else []}
            if language:
                el['language'] = language
            out.append(el)
        else:
            text = _section(value, out[-1]['type'] if out else None, n + 1 < len(tokens))
            if text is not None:
                out.append({'type': 'rich_text_section', 'elements': inline_elements(text, br=False)})
    return out


def block(md: str) -> dict:
    """``md`` as a ``rich_text`` block."""
    return {'type': 'rich_text', 'elements': elements(md)}


def canonical(md: str) -> str:
    """``md`` as read-back writes it after it's sent as a ``rich_text`` block: the round trip through `block`."""
    return render_elements(elements(md)).strip('\n')
