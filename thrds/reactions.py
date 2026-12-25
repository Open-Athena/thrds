"""Own reactions as desired state (``specs/done/reactions.md`` §1).

A message's last line may list the reactions the session's identity should have on it, in order::

    Pick a day:

    <!-- reactions: one two three -->

``push`` and ``promote`` converge them after the content (``core.sync``): they add what's missing, in the listed
order, and remove the identity's other reactions on that message; ``<!-- reactions: -->`` removes them all. A message
without the line leaves its reactions alone, so one tapped by hand isn't removed by a push from a file that never
listed it; ``pull`` then writes the line. Only the identity's own reactions are touched: Slack lets no one add or
remove another user's.

Names are Slack's (``+1``, ``white_check_mark``, a custom emoji's name), with or without colons, or the emoji
itself (``👍``). Two spellings of one emoji (``+1``, ``thumbsup``, ``👍``) are the same reaction. Read-back
(``pull``, ``fetch``) writes the line in Slack's spelling, after a blank line.

The line is an HTML comment, so gists don't render it, and it's stripped before a message is sent anywhere.
"""
from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import replace
from typing import TYPE_CHECKING

import emoji

if TYPE_CHECKING:
    from thrds.doc import DocMessage

_LINE = re.compile(r'^[ \t]*<!--[ \t]*reactions:(?P<names>.*?)-->[ \t]*$')
_NAME = re.compile(r"^[a-z0-9_+'-]+(?:::skin-tone-[2-6])?$")


def _name(token: str) -> str:
    """A directive token as a Slack reaction name: ``:+1:`` → ``+1``; ``👍`` → ``thumbsup``."""
    t = token.strip(':')
    if not _NAME.match(t):
        alias = emoji.demojize(token, language='alias')
        if alias.startswith(':') and alias.endswith(':') and alias.count(':') == 2:
            t = alias[1:-1]
    if not _NAME.match(t):
        raise ValueError(f'reactions: {token!r} is not an emoji or a Slack emoji name')
    return t


def key(name: str) -> str:
    """What two spellings of one reaction share: the emoji itself for a standard one (``+1``, ``thumbsup`` → ``👍``),
    else the name (a custom emoji's)."""
    return emoji.emojize(f':{name}:', language='alias').replace('️', '')


def split(content: str) -> tuple[str, tuple[str, ...] | None]:
    """``(body, names)``: ``content`` without its trailing reactions line, and the names it lists (``None`` without
    one). Raises on a name that isn't one."""
    lines = content.rstrip().split('\n')
    m = _LINE.match(lines[-1])
    if m is None:
        return content, None
    names = tuple(_name(t) for t in m['names'].split())
    return '\n'.join(lines[:-1]).rstrip(), names


def join(body: str, names: Sequence[str] | None) -> str:
    """``body`` with a reactions line for ``names`` (``body`` alone for ``None``): `split`'s inverse."""
    if names is None:
        return body
    return f'{body}\n\n<!-- reactions: {" ".join(names)} -->' if names else f'{body}\n\n<!-- reactions: -->'


def strip(messages: Sequence[DocMessage]) -> tuple[list[DocMessage], list[tuple[str, ...] | None]]:
    """``messages`` without their reactions lines, and each one's wanted reactions (``None``, left alone, without
    a line)."""
    out: list[DocMessage] = []
    wanted: list[tuple[str, ...] | None] = []
    for m in messages:
        body, names = split(m.content)
        out.append(m if names is None else replace(m, content=body))
        wanted.append(names)
    return out, wanted


def plan(want: Sequence[str], have: Sequence[str]) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """``(add, remove)`` taking ``have`` to ``want``: what's missing, in ``want``'s order, and what isn't wanted."""
    seen = {key(n) for n in have}
    add: list[str] = []
    for n in want:
        if (k := key(n)) not in seen:
            seen.add(k)
            add.append(n)
    want_keys = {key(n) for n in want}
    return tuple(add), tuple(n for n in have if key(n) not in want_keys)
