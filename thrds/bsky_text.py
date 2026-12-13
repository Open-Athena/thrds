"""Markdown ↔ Bluesky post text + facets, with no `atproto` dependency (`thrds.bsky` wraps it in SDK models).

Bluesky has no markup: a post is plain text plus *facets*, annotations over UTF-8 byte ranges that make a span a
link, a mention or a hashtag. A client that sends none gets none: the app shows a bare URL as plain, unclickable
text. So:

- a bare ``http(s)://`` URL gets a link facet over itself;
- ``[text](url)`` is sent as ``text`` with a link facet carrying ``url``;
- ``@handle.domain`` is a mention (the caller resolves the handle to a DID, and drops it if that fails);
- ``#tag`` (not all digits) is a tag facet.

Code spans and fences are left alone, as is ``![alt](url)``. `to_markdown` inverts the link part: a link facet whose
text isn't its URL reads back as ``[text](url)``, so a synced post compares equal to its doc next run. Mentions and
tags read back as their text, which is what they were written as.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

FacetKind = Literal['link', 'mention', 'tag']


@dataclass(frozen=True)
class Facet:
    """A facet over UTF-8 bytes ``[start, end)``. ``value``: the URL (link), handle or DID (mention), or tag."""
    start: int
    end: int
    kind: FacetKind
    value: str


_HANDLE = r'(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?'
_TOKEN = re.compile(
    r'(?P<code>(?P<ticks>`+)[\s\S]*?(?P=ticks))'
    r'|(?P<mdlink>(?P<img>!)?\[(?P<label>[^\]\n]+)\]\((?P<href>[^)\s]+)\))'
    r'|(?P<url>https?://[^\s<>\[\]`]+)'
    rf'|(?<![\w@.])@(?P<handle>{_HANDLE})'
    r'|(?:(?<=\s)|^)#(?P<tag>[^\s#]+)',
    re.MULTILINE,
)
# Trailing characters that end a sentence or close markup rather than belong to the URL / tag before them.
_TRAILING = '.,;:!?\'"*_'
_TAG_MAX = 64


def _trim_url(url: str) -> str:
    """Drop trailing punctuation, and a ``)`` with no ``(`` to close (``(see https://x.io)``), keeping a balanced one
    (``https://en.wikipedia.org/wiki/A_(b)``)."""
    while url:
        if url[-1] in _TRAILING:
            url = url[:-1]
        elif url[-1] == ')' and url.count(')') > url.count('('):
            url = url[:-1]
        else:
            break
    return url


def to_bsky(md: str) -> tuple[str, list[Facet]]:
    """``md`` as Bluesky post text and its facets (mentions carry the handle, unresolved)."""
    out: list[str] = []
    facets: list[Facet] = []
    nbytes = 0

    def emit(s: str, kind: FacetKind | None = None, value: str | None = None) -> None:
        nonlocal nbytes
        n = len(s.encode())
        if kind is not None:
            facets.append(Facet(nbytes, nbytes + n, kind, value))
        out.append(s)
        nbytes += n

    pos = 0
    for m in _TOKEN.finditer(md):
        emit(md[pos:m.start()])
        pos = m.end()
        whole = m.group()
        if m.group('code') is not None or m.group('img'):
            emit(whole)
        elif m.group('mdlink') is not None:
            emit(m.group('label'), 'link', m.group('href'))
        elif m.group('url') is not None:
            url = _trim_url(whole)
            emit(url, 'link', url)
            emit(whole[len(url):])
        elif m.group('handle') is not None:
            emit(whole, 'mention', m.group('handle'))
        else:
            tag = m.group('tag').rstrip(_TRAILING + ')')
            if tag and not tag.isdigit() and len(tag) <= _TAG_MAX:
                emit(f'#{tag}', 'tag', tag)
                emit(whole[1 + len(tag):])
            else:
                emit(whole)
    emit(md[pos:])
    return ''.join(out), facets


def to_markdown(text: str, facets: list[Facet]) -> str:
    """Post text and its facets back as Markdown: each link facet whose text isn't its URL becomes ``[text](url)``.
    A facet whose range isn't on character boundaries in ``text`` (only a foreign post could carry one) is skipped,
    leaving its text as is."""
    data = text.encode()
    out: list[str] = []
    pos = 0
    for f in sorted((f for f in facets if f.kind == 'link'), key=lambda f: f.start):
        if f.start < pos or f.end > len(data):
            continue
        try:
            before, label = data[pos:f.start].decode(), data[f.start:f.end].decode()
        except UnicodeDecodeError:
            continue
        out.append(before)
        out.append(label if label == f.value else f'[{label}]({f.value})')
        pos = f.end
    out.append(data[pos:].decode())
    return ''.join(out)
