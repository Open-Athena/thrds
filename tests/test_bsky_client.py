"""`BskyClient` against a fake `atproto` client: what it sends, and what it reads back."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

pytest.importorskip('atproto')

from atproto import models  # noqa: E402
from atproto_client.exceptions import BadRequestError  # noqa: E402

from thrds.bsky import BskyClient  # noqa: E402

F = models.AppBskyRichtextFacet
ME = 'did:plc:me'


class FakeAt:
    """Records `send_post` calls; serves one canned thread to `get_post_thread`."""

    def __init__(self, thread=None, handles: dict[str, str] | None = None):
        self.me = SimpleNamespace(did=ME)
        self.sent: list[tuple[str, list | None]] = []
        self.thread = thread
        self.handles = handles or {}

    def send_post(self, text, reply_to=None, facets=None):
        self.sent.append((text, facets))
        return SimpleNamespace(uri=f'at://{ME}/app.bsky.feed.post/{len(self.sent)}')

    def get_post_thread(self, uri, depth):
        return SimpleNamespace(thread=self.thread)

    def resolve_handle(self, handle):
        if handle not in self.handles:
            raise BadRequestError()
        return SimpleNamespace(did=self.handles[handle])


def dump(facets) -> list[dict] | None:
    return None if facets is None else [f.model_dump(by_alias=True, exclude_none=True) for f in facets]


def link(start: int, end: int, uri: str) -> dict:
    return {
        'features': [{'uri': uri, '$type': 'app.bsky.richtext.facet#link'}],
        'index': {'byteEnd': end, 'byteStart': start, '$type': 'app.bsky.richtext.facet#byteSlice'},
        '$type': 'app.bsky.richtext.facet',
    }


def test_post_links_urls():
    """A bare URL goes out with a link facet over it, and `[text](url)` as its text with a link facet: without facets
    Bluesky shows a URL as plain, unclickable text."""
    at = FakeAt()
    msg = BskyClient(client=at).post('Docs: https://x.io/a and [the spec](https://x.io/b).')
    assert [(text, dump(facets)) for text, facets in at.sent] == [(
        'Docs: https://x.io/a and the spec.',
        [link(6, 20, 'https://x.io/a'), link(25, 33, 'https://x.io/b')],
    )]
    assert msg.content == 'Docs: https://x.io/a and [the spec](https://x.io/b).'


def test_post_mentions_and_tags():
    """`@handle` becomes a mention facet when the handle resolves (and stays text when it doesn't); `#tag` a tag facet."""
    at = FakeAt(handles={'alice.bsky.social': 'did:plc:alice'})
    BskyClient(client=at).post('Hi @alice.bsky.social and @nobody.example #thrds')
    assert [(text, dump(facets)) for text, facets in at.sent] == [(
        'Hi @alice.bsky.social and @nobody.example #thrds',
        [
            {
                'features': [{'did': 'did:plc:alice', '$type': 'app.bsky.richtext.facet#mention'}],
                'index': {'byteEnd': 21, 'byteStart': 3, '$type': 'app.bsky.richtext.facet#byteSlice'},
                '$type': 'app.bsky.richtext.facet',
            },
            {
                'features': [{'tag': 'thrds', '$type': 'app.bsky.richtext.facet#tag'}],
                'index': {'byteEnd': 48, 'byteStart': 42, '$type': 'app.bsky.richtext.facet#byteSlice'},
                '$type': 'app.bsky.richtext.facet',
            },
        ],
    )]


def test_post_plain_text_sends_no_facets():
    at = FakeAt()
    BskyClient(client=at).post('Nothing to link here.')
    assert at.sent == [('Nothing to link here.', None)]


def test_list_messages_reads_links_back():
    """Read-back writes a link facet whose text differs from its URL as `[text](url)`, so a post synced from
    `[the spec](…)` compares equal next run instead of being deleted and reposted (Bluesky has no edit)."""
    facets = [
        F.Main(index=F.ByteSlice(byte_start=6, byte_end=20), features=[F.Link(uri='https://x.io/a')]),
        F.Main(index=F.ByteSlice(byte_start=25, byte_end=33), features=[F.Link(uri='https://x.io/b')]),
    ]
    record = SimpleNamespace(text='Docs: https://x.io/a and the spec.', facets=facets)
    post = SimpleNamespace(uri=f'at://{ME}/app.bsky.feed.post/1', record=record, author=SimpleNamespace(did=ME))
    at = FakeAt(thread=SimpleNamespace(post=post, replies=[]))
    msgs = BskyClient(client=at).list_messages(post.uri)
    assert [(m.id, m.content) for m in msgs] == [(post.uri, 'Docs: https://x.io/a and [the spec](https://x.io/b).')]
