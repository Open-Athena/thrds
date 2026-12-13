"""`thrds.bsky_text`: Markdown → Bluesky text + facets, and link facets back to Markdown."""
from __future__ import annotations

import pytest

from thrds.bsky_text import Facet, to_bsky, to_markdown


def link(start: int, end: int, uri: str) -> Facet:
    return Facet(start, end, 'link', uri)


@pytest.mark.parametrize('md, text, facets', [
    ('see https://x.io/a', 'see https://x.io/a', [link(4, 18, 'https://x.io/a')]),
    # Sentence punctuation and markup after a URL aren't part of it.
    ('see https://x.io/a.', 'see https://x.io/a.', [link(4, 18, 'https://x.io/a')]),
    ('**https://x.io/a**', '**https://x.io/a**', [link(2, 16, 'https://x.io/a')]),
    # An unmatched `)` closes the parenthetical; a matched one belongs to the URL.
    ('(see https://x.io/a)', '(see https://x.io/a)', [link(5, 19, 'https://x.io/a')]),
    ('https://en.wikipedia.org/wiki/A_(b)', 'https://en.wikipedia.org/wiki/A_(b)', [link(0, 35, 'https://en.wikipedia.org/wiki/A_(b)')]),
    ('[the spec](https://x.io/b)', 'the spec', [link(0, 8, 'https://x.io/b')]),
    ('[https://a.io](https://b.io)', 'https://a.io', [link(0, 12, 'https://b.io')]),
    # Offsets count UTF-8 bytes: `é` is 2.
    ('café https://x.io', 'café https://x.io', [link(6, 18, 'https://x.io')]),
    ('#thrds and issue #12.', '#thrds and issue #12.', [Facet(0, 6, 'tag', 'thrds')]),
    ('tag at the end #done.', 'tag at the end #done.', [Facet(15, 20, 'tag', 'done')]),
    ('# A heading', '# A heading', []),
    ('hi @alice.bsky.social!', 'hi @alice.bsky.social!', [Facet(3, 21, 'mention', 'alice.bsky.social')]),
    ('mail a@b.co', 'mail a@b.co', []),
    # Code and images are left as written.
    ('`[a](https://x.io)` and `https://x.io`', '`[a](https://x.io)` and `https://x.io`', []),
    ('```\nhttps://x.io\n```', '```\nhttps://x.io\n```', []),
    ('![alt](https://x.io/i.png)', '![alt](https://x.io/i.png)', []),
    ('no links', 'no links', []),
])
def test_to_bsky(md, text, facets):
    assert to_bsky(md) == (text, facets)


@pytest.mark.parametrize('md', [
    'Docs: https://x.io/a and [the spec](https://x.io/b).',
    'café [ünïcode](https://x.io/ü) after',
    '[https://a.io](https://b.io)',
    '#thrds @alice.bsky.social https://x.io/a',
])
def test_round_trip(md):
    """Read-back of what `to_bsky` sends gives the Markdown back (mention facets carry a DID once sent; they read back
    as their text either way)."""
    assert to_markdown(*to_bsky(md)) == md


def test_to_markdown_skips_facets_off_character_boundaries():
    """A foreign post's facet that splits a character is ignored rather than corrupting the text."""
    assert to_markdown('é https://x.io', [link(1, 2, 'https://y.io'), link(3, 15, 'https://x.io')]) == 'é https://x.io'


def test_to_markdown_ignores_mentions_and_tags():
    assert to_markdown('#t @a.b', [Facet(0, 2, 'tag', 't'), Facet(3, 7, 'mention', 'did:plc:a')]) == '#t @a.b'
