from __future__ import annotations

import base64
import hashlib
import json
import random
import re
import sys
import time
from collections.abc import Callable, Iterable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from itertools import islice
from pathlib import Path
from urllib.parse import urlencode

from . import _http
from .chrome import (
    Chrome,
    ChromeEdit,
    drop_line as drop_chrome_line,
    has_chrome,
    locate as locate_chrome,
    normalize_glyphs,
    parse as parse_chrome,
    render as render_chrome,
    split as split_chrome,
)
from .core import Image, Message, Msg, OrphanedRepliesError, SyncOptions, SyncResult, Thread, sync
from .doc import Doc, DocMessage, DocSyncResult, DocThread, Frontmatter
from .slack_methods import GET_METHODS, JSON_METHODS
from .imageblock import (
    ImageRef,
    bust_token,
    from_block as image_from_block,
    image_line,
    is_upload_ref,
    slack_file_block,
    split_trailing_images,
    to_block as image_to_block,
    upload_marker,
    upload_path,
    upload_sha,
)
from .linked import (
    LinkedSyncResult,
    LinkedThread,
    Section,
    build_detail_messages,
    build_summary_partition,
    render_summary_from_partition,
)
from .mrkdwn import (
    decode_entities as _decode_entities,
    emoji_names,
    find_custom_shortcodes,
    slack_canonical_links,
    substitute_custom_emoji,
    to_markdown as _slack_to_md,
    to_slack as _md_to_slack,
)
from .refs import (
    PLACEHOLDER_URL,
    doc_has_refs,
    substitute_doc_refs,
    thread_has_refs,
    validate_refs,
)
from . import remotes
from .remotes import Remote
from .richblocks import block as rich_text_block, canonical as rich_canonical, has_list, rich_lists_enabled
from .richtext import render as render_rich_text, rich_text_enabled
from .moves import MovePlan, OldMessage
from .state import PROD_REMOTE, SessionState, ThreadEntry, ThreadTarget
from .tableblock import (
    Table,
    canonical as canonical_tables,
    canonical_table,
    from_block as table_from_block,
    split_tables,
    table_markdown,
    to_block as table_to_block,
)
from .tracking import PROD, STAGING
from .md import resolve_messages
from .reactions import join as join_reactions, strip as strip_reactions
from .watch import is_command, is_mark
from .threadfile import (
    SLUG_RE,
    dedupe_thread_filename,
    next_index,
    parse_thread_filename,
    slugify,
    thread_files,
)

THRDS_METADATA_EVENT_TYPE = 'thrds'

SLACK_MESSAGE_LIMIT = 4000
# A `section` block's text maxes out below the 4000 a plain `text` message
# allows, so a body in between finalizes as text rather than being split.
SLACK_SECTION_LIMIT = 3000
# Blocks per message.
SLACK_BLOCKS_LIMIT = 50
# Page size for paginated `conversations.history` / `.replies` reads: Slack
# recommends ≤200 (it allows up to 999 but may return fewer).
HISTORY_PAGE_SIZE = 200


_UPLOAD_SUFFIXES = {'.png', '.jpg', '.jpeg', '.gif'}


def section_blocks(text: str, *, lines: bool = False) -> list[dict]:
    """``text`` (wire mrkdwn) as ``section`` blocks of at most `SLACK_SECTION_LIMIT` chars each: one block when it
    fits, else split at paragraph breaks (blank lines), each block holding whole paragraphs. Slack caps a section's
    text, not the message's, so a long body above image blocks stays one message; `_message_markdown` joins the
    sections back with a blank line, so the split round-trips. A single paragraph over the limit raises: a split
    inside one would read back as a paragraph break.

    ``lines``: a paragraph over the limit is split at its line breaks instead, each block holding whole lines. That
    split reads back with a blank line where it fell, so it's for a body the caller keeps itself and only ever posts
    or edits whole (e.g. a rolling report), not one synced back from Slack. A single line over the limit still
    raises."""
    chunks: list[str] = []
    for para in text.split('\n\n'):
        if len(para) > SLACK_SECTION_LIMIT:
            if not lines:
                raise ValueError(
                    f"Message body has a paragraph over Slack's {SLACK_SECTION_LIMIT}-char section limit "
                    f"({len(para)} chars); break it with a blank line or shorten it"
                )
            chunks.extend(_line_chunks(para))
        elif chunks and len(chunks[-1]) + 2 + len(para) <= SLACK_SECTION_LIMIT:
            chunks[-1] += '\n\n' + para
        else:
            chunks.append(para)
    return [{"type": "section", "text": {"type": "mrkdwn", "text": c}} for c in chunks]


def stored_bytes(text: str) -> int:
    """``text``'s size as Slack counts a message's ``text`` against `SLACK_MESSAGE_LIMIT`: the UTF-8 bytes of the text as
    Slack stores it, each ``&`` as ``&amp;`` (5 bytes; it escapes them even inside a link's URL)."""
    return len(text.encode()) + 4 * text.count('&')


def fallback_text(wire: str) -> str:
    """``wire`` as a block message's top-level ``text``, within `SLACK_MESSAGE_LIMIT` `stored_bytes`.

    Slack rejects ``text`` over 4,000 (``msg_too_long``) even when blocks carry the content, and the count is neither code
    points nor plain UTF-8 bytes: disky cw's digest OP was accepted at 3,885 code points / 3,938 bytes with 14 ``&``
    (3,994 stored bytes) and refused at 3,904 / 3,955 with 15 (4,015), 2026-11-28/29. Beside blocks it's only the
    notification / accessibility fallback, so a longer one is cut at the last line break that leaves room for a trailing
    ``…`` (a single line over the cap is cut within it, at a character boundary). The blocks keep the whole body, and
    read-back (`_message_markdown`) uses them, not ``text``.

    Slack stores ``text`` with its line breaks turned into spaces whenever the message has blocks (``section`` or
    ``rich_text``; probed 2026-12-23, ``chat.postMessage`` and ``chat.update`` alike), so a multi-line fallback reads as
    one line in notifications and search. A message typed in Slack's own client keeps them, so an EDIT of one flattens
    its fallback. Nothing in the payload avoids that short of sending no blocks."""
    if stored_bytes(wire) <= SLACK_MESSAGE_LIMIT:
        return wire
    room = SLACK_MESSAGE_LIMIT - stored_bytes('…')
    end = 0
    for c in wire:
        room -= stored_bytes(c)
        if room < 0:
            break
        end += 1
    head = wire[:end]
    cut = head.rfind('\n')
    if cut > 0:
        return head[:cut] + '\n…'
    return head + '…'


def _line_chunks(para: str) -> list[str]:
    """``para``'s lines packed in order into pieces of at most `SLACK_SECTION_LIMIT` chars."""
    out: list[str] = []
    for line in para.split('\n'):
        if len(line) > SLACK_SECTION_LIMIT:
            raise ValueError(
                f"Message body has a line over Slack's {SLACK_SECTION_LIMIT}-char section limit ({len(line)} chars)"
            )
        if out and len(out[-1]) + 1 + len(line) <= SLACK_SECTION_LIMIT:
            out[-1] += '\n' + line
        else:
            out.append(line)
    return out


def _tables_as_text(segments: list[str | Table]) -> str:
    """A body split by `split_tables`, with its tables as pipe lines (no style comments): the ``text`` fallback."""
    return '\n\n'.join(table_markdown(seg, comment=False) if isinstance(seg, Table) else seg for seg in segments)


def _block_by_block(blocks: list[dict]) -> bool:
    """Whether a message's body has to be read block by block (`_markdown_by_block`): it has a ``table``, ``header``
    or ``divider`` block, more than one ``rich_text`` block (Slack splits a ``markdown`` block's translation, or a
    pasted message, around its headers, dividers and tables), or a ``rich_text`` block beside a ``section`` (a draft
    of ours with lists, its chrome line in a section of its own: `SlackClient._lift_blocks`)."""
    kinds = [b.get("type") for b in blocks]
    return (
        any(k in ("table", "header", "divider") for k in kinds)
        or kinds.count("rich_text") > 1
        or ("rich_text" in kinds and "section" in kinds)
    )


def _markdown_by_block(blocks: list[dict], table_wrap: bool) -> str:
    """A message's body block by block in order, joined by blank lines.

    thrds' own (`SlackClient._lift_blocks`): runs of ``section`` mrkdwn → Markdown, a draft's chrome line split off
    the last run, and each table → a Markdown table (`thrds.tableblock`). Foreign ones (a pasted table, a ``markdown``
    block, the Slack MCP), and ours with lists, carry ``rich_text`` blocks instead of sections, rendered with
    `thrds.richtext`, and a ``section`` beside them is our draft chrome, skipped; their tables render the same way. A table's style comment is written where it differs from ``table_wrap``. A ``header`` reads
    back as a heading of its ``level`` (``#`` when it has none), a ``divider`` as ``---``."""
    foreign = any(b.get("type") == "rich_text" for b in blocks)
    parts: list[str] = []
    run: list[str] = []

    def flush(last: bool) -> None:
        if not run:
            return
        text = "\n\n".join(run)
        if last and parts and len(run) == 1 and parse_chrome(text.strip()) is not None:
            # A draft's chrome in a section of its own, after a closing table (`chrome.split` wants 2+ lines).
            text = ""
        elif last:
            text = split_chrome(text)[0]
        parts.append(_slack_to_md(text))
        run.clear()

    for b in blocks:
        kind = b.get("type")
        if kind == "table":
            flush(False)
            parts.append(table_markdown(table_from_block(b), wrap=table_wrap))
        elif kind == "header":
            flush(False)
            parts.append(f'{"#" * (b.get("level") or 1)} {(b.get("text") or {}).get("text", "")}')
        elif kind == "divider":
            flush(False)
            parts.append("---")
        elif kind == "section" and not foreign and (b.get("text") or {}).get("text"):
            run.append(b["text"]["text"])
        elif kind == "rich_text":
            parts.append(render_rich_text([b]) or "")
    flush(True)
    return "\n\n".join(p.strip("\n") for p in parts if p.strip())


def _image_sha(data: bytes) -> str:
    """16-hex-char content hash — the identity of an uploaded image."""
    return hashlib.sha256(data).hexdigest()[:16]


@dataclass(frozen=True)
class AdoptedThread:
    """A thread discovered in the staging channel and taken into the session."""
    slug: str
    filename: str
    thread: DocThread


def _has_list_block(msg: dict) -> bool:
    """Whether ``msg`` holds a ``rich_text_list``: a real list, as the composer and `rich_lists` send it."""
    return any(
        e.get("type") == "rich_text_list"
        for b in msg.get("blocks") or []
        if b.get("type") == "rich_text"
        for e in b.get("elements") or []
    )


def _slack_icon_url(msg: dict) -> str | None:
    """Extract a canonical icon URL from a Slack message dict.

    `conversations.replies` returns an `icons` object with multiple sized
    URLs (`image_original`, `image_72`, `image_48`, etc.). Prefer the
    original for round-trip fidelity; fall back to any `image_*` key if
    the original is absent (some responses omit it).
    """
    icons = msg.get("icons") or {}
    if not icons:
        return None
    if "image_original" in icons:
        return icons["image_original"]
    for k, v in icons.items():
        if k.startswith("image_") and isinstance(v, str):
            return v
    return None


def request_shape(data: dict | None) -> str | None:
    """A message request's sizes, for an error about it: the ``text`` length (and its `stored_bytes`, what Slack's
    4,000 counts), the block count and the longest ``section``'s text length. ``None`` for a request with neither
    ``text`` nor ``blocks``."""
    if not data or ("text" not in data and "blocks" not in data):
        return None
    parts = []
    text = data.get("text")
    if isinstance(text, str):
        parts.append(f"text {len(text)} chars / {stored_bytes(text)} stored bytes")
    blocks = data.get("blocks")
    if isinstance(blocks, list):
        parts.append(f"{len(blocks)} blocks")
        sections = [
            len(b["text"]["text"]) for b in blocks
            if isinstance(b, dict) and b.get("type") == "section" and isinstance((b.get("text") or {}).get("text"), str)
        ]
        if sections:
            parts.append(f"longest section {max(sections)} chars")
    return ", ".join(parts)


# Slack methods that a retry after an unknown outcome (a 5xx, a timeout) could do twice.
_NOT_IDEMPOTENT = frozenset({
    "chat.postMessage",
    "chat.postEphemeral",
    "chat.scheduleMessage",
    "chat.meMessage",
    "conversations.create",
    "files.completeUploadExternal",
    "files.getUploadURLExternal",
    "apps.manifest.create",
    # A rotation that landed unseen may have spent the refresh token a retry would send.
    "tooling.tokens.rotate",
    # Codes are single-use: a retry after an exchange that landed unseen gets `invalid_code`, hiding the real result.
    "oauth.v2.access",
    # An exchange that landed unseen has spent the legacy token a retry would send.
    "oauth.v2.exchange",
})


def encoding_of(endpoint: str, method: str | None = None, form: bool | None = None) -> str:
    """How `api_request` sends ``endpoint``: ``"get"`` (``data`` as the query string), ``"json"`` or ``"form"`` (a
    POST body). By default, as Slack's reference documents the method (`slack_methods`, generated from it): a GET,
    else JSON where the method lists ``application/json``, else form-encoded (Slack ignores a JSON body there, and
    takes form-encoded arguments everywhere: a JSON POST to `conversations.list` drops its ``types``, so only public
    channels come back). ``method`` ``"GET"`` / ``"POST"`` and ``form`` override that, for a method the reference
    doesn't list."""
    if method not in (None, "GET", "POST"):
        raise ValueError(f"encoding_of: method {method!r}; expected 'GET', 'POST' or None")
    if method == "GET":
        return "get"
    if form is not None:
        return "form" if form else "json"
    if method is None and endpoint in GET_METHODS:
        return "get"
    return "json" if endpoint in JSON_METHODS else "form"


def api_request(
    endpoint: str,
    token: str | None,
    data: dict | None = None,
    method: str | None = None,
    *,
    form: bool | None = None,
    basic: tuple[str, str] | None = None,
) -> dict:
    """One Slack Web API call, through `_http.send`: a 429 waits out ``Retry-After``; a 5xx, a timeout or a non-JSON
    2xx is retried unless ``endpoint`` is in `_NOT_IDEMPOTENT`. Returns the ``ok: true`` body; raises `SlackApiError`.

    Sent as Slack documents ``endpoint`` (`encoding_of`; ``method`` / ``form`` override it): a GET sends ``data`` as
    the query string, a POST as JSON or form-encoded (string values). ``token`` ``None`` sends no ``Authorization``
    header, unless ``basic`` is an app's ``(client_id, client_secret)``, sent as HTTP Basic auth (`oauth.v2.access`).
    Neither ever appears in an error."""
    encoding = encoding_of(endpoint, method, form)
    method = "GET" if encoding == "get" else "POST"
    url = f"https://slack.com/api/{endpoint}"
    if token is not None and basic is not None:
        raise ValueError("api_request: pass a token or Basic credentials, not both")
    if basic is not None:
        headers = {"Authorization": "Basic " + base64.b64encode(f"{basic[0]}:{basic[1]}".encode()).decode()}
    else:
        headers = {} if token is None else {"Authorization": f"Bearer {token}"}
    if encoding == "get":
        if data:
            url = f"{url}?{urlencode(data)}"
        body = None
    elif encoding == "form":
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        body = urlencode(data or {}).encode()
    else:
        headers["Content-Type"] = "application/json; charset=utf-8"
        body = json.dumps(data).encode() if data else None
    shape = request_shape(data)
    idempotent = encoding == "get" or endpoint not in _NOT_IDEMPOTENT

    def parse(resp: _http.Response) -> dict:
        if resp.status == 429:
            raise _http.Retryable(f"HTTP 429: {resp.snippet()}", resp.retry_after() or 1.0)
        if resp.status >= 400:
            raise SlackApiError(endpoint, f"http_{resp.status}", f"Slack API error: {resp.status} {resp.text}", shape)
        try:
            result = resp.json()
        except json.JSONDecodeError:
            result = None
        if not isinstance(result, dict):
            # A proxy's HTML page on a 200: retried when it's safe to send twice.
            if idempotent:
                raise _http.Retryable(f"HTTP {resp.status}, non-JSON body: {resp.snippet()}")
            raise SlackApiError(endpoint, "invalid_response", f"Slack API error: HTTP {resp.status}, non-JSON body: {resp.snippet()}", shape)
        return result

    try:
        # `sleep` looks up `time.sleep` per call, so a test's patch of it applies.
        result = _http.send(method, url, parse, body=body, headers=headers, idempotent=idempotent, sleep=lambda t: time.sleep(t))
    except _http.Exhausted as e:
        raise _api_error(endpoint, e, shape) from e
    if not result.get("ok"):
        error = result.get("error")
        raise SlackApiError(
            endpoint,
            error if isinstance(error, str) else "unknown_error",
            f"Slack API error: {result.get('error', result)}",
            shape,
            response=result,
        )
    return result


def _api_error(endpoint: str, e: _http.Exhausted, shape: str | None = None) -> SlackApiError:
    """`SlackApiError` for a request `_http.send` gave up on: ``http_<status>``, ``timeout``,
    ``transport_error``, or ``invalid_response`` (a 2xx that wasn't JSON)."""
    if e.transport is not None:
        code = "timeout" if e.transport.timed_out else "transport_error"
    elif e.response is not None and e.response.status < 300:
        code = "invalid_response"
    else:
        code = f"http_{e.response.status}" if e.response is not None else "transport_error"
    return SlackApiError(endpoint, code, f"Slack API error: {code}: {e}", shape)


class SlackApiError(RuntimeError):
    """A Slack Web API call that failed: ``code`` is Slack's error string
    (``file_not_found``, ``channel_not_found``, …), ``http_<status>``,
    ``timeout``, ``transport_error`` or ``invalid_response`` (a 2xx that
    wasn't JSON). ``shape`` is the request's sizes
    (`request_shape`) when it sent ``text`` or ``blocks``; the message ends
    with it, so a ``msg_too_long`` / ``invalid_blocks`` says what was sent.
    ``response`` is the ``ok: false`` body, when Slack sent one (an
    ``invalid_manifest``'s ``errors`` are in it)."""
    def __init__(
        self,
        endpoint: str,
        code: str,
        message: str | None = None,
        shape: str | None = None,
        *,
        response: dict | None = None,
    ):
        message = message or f"Slack API error: {code}"
        super().__init__(message if shape is None else f"{message} ({endpoint}: {shape})")
        self.endpoint = endpoint
        self.code = code
        self.shape = shape
        self.response = response

    @property
    def definite(self) -> bool:
        """Whether the request certainly did nothing: Slack refused it, or a
        4xx. False for a 5xx, a timeout, a dropped connection or a non-JSON
        reply, after which a write may have landed."""
        if self.code.startswith("http_"):
            status = self.code[len("http_"):]
            return status.isdigit() and 400 <= int(status) < 500
        return self.code not in ("timeout", "transport_error", "invalid_response")


class FileNotProcessedError(RuntimeError):
    """Slack hadn't processed an upload in time. An unshared one is deleted
    (``deleted``), since nothing can use it."""
    def __init__(self, file_id: str, waited: float, deleted: bool):
        super().__init__(
            f"Slack hadn't processed file {file_id} after {waited:g} s" + (" (deleted it)" if deleted else "")
        )
        self.file_id = file_id
        self.waited = waited
        self.deleted = deleted


class FileSwapError(RuntimeError):
    """Attaching newly uploaded files failed (``__cause__``). If Slack
    definitely refused the write, this run's uploads were deleted
    (``deleted``); otherwise the write may have landed, so they're kept and
    ``file_ids`` says which they are. Reused files are never deleted."""
    def __init__(self, file_ids: Sequence[str], deleted: bool):
        ids = list(file_ids)
        what = f"file {ids[0]}" if len(ids) == 1 else f"files {', '.join(ids)}"
        s = "" if len(ids) == 1 else "s"
        fate = f"deleted the upload{s}" if deleted else f"kept the upload{s}: the write may have landed"
        super().__init__(f"attaching {what} failed ({fate})")
        self.file_ids = ids
        self.deleted = deleted

    @property
    def file_id(self) -> str | None:
        """The first (for a single-file swap, the only) upload."""
        return self.file_ids[0] if self.file_ids else None


FILE_HASHES = "thrds_files"
"""The ``metadata.event_payload`` field the swap helpers stamp the attached
files' content hashes into, in order (shared with the TS toolkit)."""


@dataclass
class FilesSwap:
    """What `replace_files` did: the message's files now (``file_ids``, in
    order), which of them this run uploaded, and which replaced files were
    deleted, or couldn't be (``undeleted``: ``(id, error)`` pairs)."""
    file_ids: list[str]
    uploaded: list[str] = field(default_factory=list)
    deleted: list[str] = field(default_factory=list)
    undeleted: list[tuple[str, Exception]] = field(default_factory=list)

    @property
    def file_id(self) -> str | None:
        """The first (for a single-file swap, the only) file."""
        return self.file_ids[0] if self.file_ids else None


@dataclass
class FileSpec:
    """A file to attach: its name and bytes (a ``str`` is sent as UTF-8)."""
    name: str
    data: bytes | str
    title: str | None = None
    alt_text: str | None = None


def hash53_bytes(data: bytes, seed: int = 0) -> str:
    """cyrb53 over bytes, as 14 hex digits: the TS toolkit's `hash53Bytes`,
    bit for bit, so a message's ``thrds_files`` hashes dedupe across both."""
    m = 0xFFFFFFFF
    h1 = (0xDEADBEEF ^ seed) & m
    h2 = (0x41C6CE57 ^ seed) & m
    for c in data:
        h1 = ((h1 ^ c) * 2654435761) & m
        h2 = ((h2 ^ c) * 1597334677) & m
    h1 = (((h1 ^ (h1 >> 16)) * 2246822507) & m) ^ (((h2 ^ (h2 >> 13)) * 3266489909) & m)
    h2 = (((h2 ^ (h2 >> 16)) * 2246822507) & m) ^ (((h1 ^ (h1 >> 13)) * 3266489909) & m)
    return format(4294967296 * (2097151 & h2) + h1, "014x")


_THUMB = re.compile(r"^thumb_\d+$")


def is_processed(file: dict) -> bool:
    """Whether Slack has processed an upload (``files.info``'s ``file``): it
    reports a ``mimetype``, and an image has thumbnails (``thumb_<n>``), which
    can lag the ``mimetype`` briefly."""
    mimetype = file.get("mimetype")
    if not isinstance(mimetype, str) or not mimetype:
        return False
    return not mimetype.startswith("image/") or any(_THUMB.match(k) for k in file)


def _definitely_not_attached(e: BaseException | None) -> bool:
    if isinstance(e, SlackApiError):
        return e.definite
    if isinstance(e, CustomSenderFilesError):
        return True
    if isinstance(e, FilesNotAttachedError):
        return _definitely_not_attached(e.__cause__)
    return False


class FilesNotAttachedError(RuntimeError):
    """`post(files=…)` landed (``ts``), but the edit attaching the files failed."""
    def __init__(self, ts: str):
        super().__init__(f"posted {ts}, but attaching its files failed")
        self.ts = ts


class CustomSenderFilesError(ValueError):
    """Slack doesn't attach files to a message with a sender override
    (``username``, ``icon_emoji`` or ``icon_url``, which make its subtype
    ``bot_message``). ``chat.update`` with ``file_ids`` returns ok, and
    ``files.info`` records a share at the message's ts, but the update's own
    ``message.files`` is ``[]``, and history and clients show no files.
    ``chat.postMessage`` with ``file_ids`` is just as silent, and thread
    replies make no difference (disky and gcs, 2026-11-20). So thrds raises
    before writing or uploading when it knows of an override, and checks the
    update's response otherwise: post and edit the message from a client
    without sender overrides."""
    def __init__(self, override: str | None, ts: str | None = None):
        target = "a message" if ts is None else f"message {ts}"
        which = "" if override is None else f" ({override})"
        super().__init__(
            f"Slack won't attach files to {target} with a sender override{which}: "
            "chat.update returns ok, but the message shows no files. Post it "
            "without `username` / `icon_emoji` / `icon_url`"
        )
        self.override = override
        self.ts = ts


def assert_files_attachable(
    username: str | None = None,
    icon_emoji: str | None = None,
    icon_url: str | None = None,
    target: dict | None = None,
) -> None:
    """Raise `CustomSenderFilesError` when files can't be attached: the
    message would be sent with a sender override, or ``target`` (a raw message
    as read back, or as ``chat.update`` echoes it) is a ``bot_message``."""
    override = (
        f'username "{username}"' if username is not None
        else f'icon_emoji "{icon_emoji}"' if icon_emoji is not None
        else "icon_url" if icon_url is not None
        else None
    )
    if override is not None:
        raise CustomSenderFilesError(override)
    if target is not None and target.get("subtype") == "bot_message":
        name = target.get("username")
        raise CustomSenderFilesError(None if name is None else f'username "{name}"', target.get("ts"))


class ScanCapReached(RuntimeError):
    """Raised by ``scan_thrds_metadata`` when ``max_pages`` is exhausted
    before ``has_more`` clears.

    Carries the state needed to resume: ``next_cursor`` is the Slack
    pagination token that would have gone into the next request (opaque
    string, safe to copy-paste back via ``--cursor``), and
    ``oldest_ts_reached`` is the min ts seen so far (a decimal string
    like ``"1784587706.222199"``, usable as a ``latest`` bound for a
    time-anchored resume). Both are ``None`` if the cap fired before
    any page returned (e.g. ``max_pages=0`` would never trigger this;
    it's disabled). Distinct exception type so callers can catch without
    swallowing real failures.
    """
    def __init__(
        self,
        message: str,
        next_cursor: str | None = None,
        oldest_ts_reached: str | None = None,
        pages_scanned: int = 0,
    ):
        super().__init__(message)
        self.next_cursor = next_cursor
        self.oldest_ts_reached = oldest_ts_reached
        self.pages_scanned = pages_scanned


@dataclass
class RecoveredSession:
    """A thrds session discovered in a channel via metadata scan (``recover`` verb).

    ``thread_ts_by_slug`` is sorted by ``ts`` (channel post-order) so downstream
    consumers see a stable iteration order.
    """
    session_id: str
    doc_slug: str
    preamble_ts: str | None
    thread_ts_by_slug: dict[str, str]
    oldest_ts: str
    newest_ts: str

    @property
    def thread_count(self) -> int:
        return len(self.thread_ts_by_slug)


USER_MENTION_RE = re.compile(r'<@([UW][A-Z0-9]+)(?:\|[^>]*)?>')


def display_name(user: dict) -> str | None:
    """The name Slack shows in a mention of ``user`` (a ``users.info`` record): the profile's display name, else the
    full name, else the username."""
    profile = user.get('profile') or {}
    return profile.get('display_name') or profile.get('real_name') or user.get('real_name') or user.get('name') or None


class SlackClient:
    def __init__(
        self,
        token: str,
        channel: str,
        username: str | None = None,
        icon_url: str | None = None,
        icon_emoji: str | None = None,
        raw: bool = False,
        table_wrap: bool = True,
        rich_lists: bool | None = None,
    ):
        """
        ``username`` / ``icon_url`` / ``icon_emoji`` are the thread-wide
        defaults; per-message overrides (via `Msg`) take precedence.
        Custom sender/icon requires the ``chat:write.customize`` scope.
        ``icon_url`` (a hosted image URL) wins over ``icon_emoji`` if both
        are set — Slack accepts one or the other on `chat.postMessage`.

        ``raw`` is the client-wide default for skipping the local-markdown →
        Slack-mrkdwn conversion on ``post`` / ``edit``. False (the default)
        preserves today's behavior — ``[text](url)`` becomes ``<url|text>``,
        ``**bold**`` becomes ``*bold*``, etc. True sends ``content`` as the
        wire ``text`` verbatim, which is what consumers already emitting
        Slack mrkdwn want (e.g. watchy's CFW renderer). Per-call override on
        ``post(..., raw=)`` / ``edit(..., raw=)`` takes precedence over this
        default; see `specs/done/raw-mrkdwn-passthrough.md`.

        ``table_wrap`` is the default wrapping for Markdown tables sent as ``table`` blocks: True wraps every column,
        False leaves Slack's default (long cells scroll sideways). A table's own ``<!-- table: … -->`` comment wins,
        ``post(..., table_wrap=)`` / ``edit(..., table_wrap=)`` override it per message, and read-back writes a comment
        only where a table differs from it. See `specs/done/slack-tables.md`.

        ``rich_lists``: a message with a Markdown list sends its prose as ``rich_text`` blocks (`thrds.richblocks`), so
        Slack shows real bullets; ``section`` mrkdwn shows ``- item`` as a literal hyphen. ``None`` (the default) reads
        `thrds.richblocks.RICH_LISTS_ENV` (on unless it's ``0``). See `specs/done/slack-rich-text-lists.md`.
        """
        self.token = token
        self.channel = channel
        self.username = username
        self.icon_url = icon_url
        self.icon_emoji = icon_emoji
        self.raw = raw
        self.table_wrap = table_wrap
        self.rich_lists = rich_lists_enabled() if rich_lists is None else rich_lists
        self._suppress_unfurls: bool = True
        self._metadata_by_content: dict[str, dict] | None = None
        self._chrome_by_content: dict[str, str] | None = None
        self._chrome_by_slug: dict[str, str] | None = None
        self._finalized_content: set[str] = set()
        self._finalized_slugs: set[str] = set()
        self._skip_op: bool = False
        self._bot_ids: tuple[str, str | None] | None = None
        self._user_cache: dict[str, dict] = {}
        # Every message's reactions as last read (ts → Slack's `reactions`), for `pull` to record others' (§2 of
        # `specs/done/reactions.md`); reads fill it, nothing writes state from here.
        self.observed_reactions: dict[str, list[dict]] = {}
        # Each thread's own messages' ts, in order, as last read (root ts → ts list): `record_staging_msg_ts` copies
        # them into the staging pointers.
        self.read_own_ts: dict[str, list[str]] = {}
        # Set while a staging thread is read or synced (`_staging_controls`): `slck watch`'s controls there aren't
        # the draft's. `_command_bot` is the app's bot user (`SessionState.bot_user`), whose mention starts a command.
        self._controls: bool = False
        self._command_bot: str | None = None
        self._channels_by_name_cache: dict[str, str] | None = None
        # Lazy-upload de-dup (`specs/slack-lazy-image-upload.md`), reset per
        # `sync`: `sha → file_id`, so one image uploads once per push. The path
        # rides in the content marker itself, so no separate staging map.
        self._uploaded_file_ids: dict[str, str] = {}

    @property
    def bot_ids(self) -> tuple[str, str | None]:
        """Lazily resolve and cache the authenticated bot's (user_id, bot_id).

        Both are needed to tag messages as `editable`: Slack returns `user`
        on human messages (match via user_id) but `bot_id` with `user: null`
        on bot_message events, so our own posts would be marked non-editable
        if we only checked `user`.
        """
        if self._bot_ids is None:
            result = self._request("auth.test")
            self._bot_ids = (result["user_id"], result.get("bot_id"))
        return self._bot_ids

    @property
    def bot_user_id(self) -> str:
        """Back-compat alias. Prefer `bot_ids` for bot/user_id both."""
        return self.bot_ids[0]

    def _request(
        self,
        endpoint: str,
        data: dict | None = None,
        method: str | None = None,
        form: bool | None = None,
    ) -> dict:
        """`api_request` with this client's token: sent as Slack documents ``endpoint`` unless ``method`` / ``form``
        say otherwise (`encoding_of`)."""
        return api_request(endpoint, self.token, data, method, form=form)

    def _metadata_for(self, content: str) -> dict | None:
        """Look up metadata for a message by its content."""
        if self._metadata_by_content is None:
            return None
        return self._metadata_by_content.get(content)

    def _paginate(
        self,
        endpoint: str,
        params: dict,
        page_size: int = HISTORY_PAGE_SIZE,
    ) -> Iterator[dict]:
        """Yield ``messages`` across every page of a cursor-paginated read.

        Always asks for ``include_all_metadata``, so each dict carries its
        ``metadata`` (``event_type`` / ``event_payload``) when it has one.
        """
        cursor: str | None = None
        while True:
            data = {**params, "limit": page_size, "include_all_metadata": True}
            if cursor:
                data["cursor"] = cursor
            result = self._request(endpoint, data)
            yield from result.get("messages", [])
            cursor = (result.get("response_metadata") or {}).get("next_cursor")
            if not cursor:
                return

    def iter_channel_history(
        self,
        channel: str | None = None,
        *,
        oldest: str | None = None,
        latest: str | None = None,
        include_replies: bool = False,
        page_size: int = HISTORY_PAGE_SIZE,
    ) -> Iterator[dict]:
        """Every message in ``channel`` (default ``self.channel``), newest first, as raw Slack dicts.

        Pages through ``conversations.history`` back to ``oldest`` (and from
        ``latest``, both Slack ts strings). With ``include_replies``, each
        top-level message that has replies is followed by its thread's
        replies (oldest first, parent excluded), which history alone never
        returns: the read an audit/repair tool for a bot that posts into
        threads needs. Lazy, so a consumer that stops early stops paging.
        """
        channel = channel or self.channel
        params: dict = {"channel": channel}
        if oldest is not None:
            params["oldest"] = oldest
        if latest is not None:
            params["latest"] = latest
        for m in self._paginate("conversations.history", params, page_size):
            yield m
            if include_replies and m.get("reply_count", 0) > 0:
                yield from (
                    r for r in self.iter_thread_raw(channel, m["ts"])
                    if r.get("ts") != m["ts"]
                )

    def list_channel_history(
        self,
        channel: str,
        limit: int | None = 20,
        *,
        oldest: str | None = None,
        latest: str | None = None,
        include_replies: bool = False,
    ) -> list[dict]:
        """Fetch the last ``limit`` messages (``None``: all) from ``channel`` as raw Slack dicts.

        Low-level accessor for CRUD/scripting (``thrds slack history``) —
        returns unwrapped dicts (``ts`` / ``user`` / ``bot_id`` / ``username``
        / ``text`` / ``metadata`` / …) rather than typed `Message`s. ``text``
        is the wire mrkdwn as Slack returns it (no ``to_markdown`` roundtrip);
        this matches the "raw by default" ethos of the CRUD verbs. Takes
        ``channel`` explicitly (like `scan_thrds_metadata`) so it can be
        called without stomping ``self.channel``. Paginates; see
        `iter_channel_history` for ``oldest`` / ``latest`` /
        ``include_replies`` (replies count toward ``limit``).
        """
        page_size = HISTORY_PAGE_SIZE if limit is None else max(1, min(limit, HISTORY_PAGE_SIZE))
        it = self.iter_channel_history(
            channel,
            oldest=oldest,
            latest=latest,
            include_replies=include_replies,
            page_size=page_size,
        )
        return list(it if limit is None else islice(it, limit))

    def iter_thread_raw(self, channel: str, thread_ts: str) -> Iterator[dict]:
        """A thread's messages (OP first, then replies), paging through ``conversations.replies``."""
        return self._paginate("conversations.replies", {"channel": channel, "ts": thread_ts})

    def list_thread_raw(
        self,
        channel: str,
        thread_ts: str,
    ) -> list[dict]:
        """Fetch a thread (``thread_ts`` OP + replies) as raw Slack dicts.

        Parallel to `list_channel_history` — returns unwrapped dicts (no
        typed `Message` wrapping, no ``to_markdown`` conversion on wire text)
        for CRUD/scripting via ``thrds slack thread``. The typed
        `list_messages` counterpart is what `sync()` consumes and
        converts back to local markdown. Paginates, so a thread past one
        page comes back whole.
        """
        return list(self.iter_thread_raw(channel, thread_ts))

    def find_by_metadata(
        self,
        event_type: str,
        match: Callable[[dict], bool] = lambda payload: True,
        *,
        channel: str | None = None,
        thread_ts: str | None = None,
        oldest: str | None = None,
        include_replies: bool = False,
    ) -> dict | None:
        """The first message tagged ``metadata.event_type == event_type`` whose payload satisfies ``match``.

        Searches the thread at ``thread_ts`` when given, else the channel's
        history (newest first) back to ``oldest``, descending into threads
        when ``include_replies``. How a bot finds "its" message without a
        database. Returns the raw Slack dict, or ``None``.
        """
        channel = channel or self.channel
        messages = (
            self.iter_thread_raw(channel, thread_ts)
            if thread_ts is not None
            else self.iter_channel_history(channel, oldest=oldest, include_replies=include_replies)
        )
        for m in messages:
            md = m.get("metadata") or {}
            if md.get("event_type") == event_type and match(md.get("event_payload") or {}):
                return m
        return None

    @staticmethod
    def _message_markdown(m: dict, table_wrap: bool = True) -> str:
        """A message's body as local markdown, with staging chrome removed.

        Three sources, in descending fidelity:

        1. A lone ``section`` block — one of our own *finalized* posts, whose
           chrome lives in a sibling ``context`` block and so never reaches
           here. Its text is wire mrkdwn.
        2. Slack's ``rich_text`` block — Slack's own parse of the message,
           which is structured rather than re-derived. See `thrds.richtext`.
        3. The flat ``text`` field, reverse-engineered with regexes. The
           original path, now the fallback for shapes we don't recognize.

        Chrome comes off differently per source because it's authored in Slack
        mrkdwn: in (3) it's parsed and stripped directly; in (2) the body has
        already been rendered to markdown, so the line is dropped by the
        *position* `chrome.locate` found in the raw text — which is always an
        extremity, and doesn't require a second grammar for rendered chrome.
        In (1) the section text gets `split_chrome` applied: a draft that
        carries image blocks folds its chrome line into the section (see
        `_lift_image_blocks`); for finalized posts (chrome in a sibling
        context block) the split is a no-op.

        `image` blocks are translated back to `![alt](url)` lines appended
        after the body (a `thrds_bust` param comes off as a `{bust}` suffix),
        so pulled content round-trips `specs/editable-image-blocks.md` syntax.

        A message with ``table``, ``header`` or ``divider`` blocks, or several ``rich_text`` blocks, reads block by
        block instead (`_markdown_by_block`): tables written as Markdown tables, with a style comment where their
        wrapping differs from ``table_wrap`` (`specs/done/slack-tables.md`), headers as ``#`` headings, dividers as
        ``---``.
        """
        blocks = m.get("blocks") or []
        image_lines = [
            image_line(ref)
            for ref in (image_from_block(b) for b in blocks)
            if ref is not None
        ]
        sections = [
            b for b in blocks
            if b.get("type") == "section" and (b.get("text") or {}).get("text")
        ]
        body: str | None = None
        if _block_by_block(blocks):
            body = _markdown_by_block(blocks, table_wrap)
        elif len(sections) == 1 or (sections and not any(b.get("type") == "rich_text" for b in blocks)):
            # One of our posts: a body over the section limit spans several (`section_blocks`, split at blank lines).
            body = _slack_to_md(split_chrome("\n\n".join(b["text"]["text"] for b in sections))[0])
        else:
            raw = m.get("text", "")
            if rich_text_enabled():
                rendered = render_rich_text(m.get("blocks"))
                if rendered is not None:
                    found = locate_chrome(raw)
                    body = (
                        drop_chrome_line(rendered, found[0])
                        if found is not None else rendered
                    )
            if body is None:
                body = _slack_to_md(split_chrome(raw)[0])
        # A thread file's message bodies are stripped (`thrds.md`), so read-back is too: the composer can leave a
        # trailing space (e.g. after an emoji ending a list item), which would otherwise never match the file.
        body = body.strip() if body else body
        if image_lines:
            return '\n\n'.join(([body] if body else []) + image_lines)
        return body

    def list_messages(self, thread_id: str) -> list[Message]:
        raw = self.list_thread_raw(self.channel, thread_id)
        self._observe_reactions(raw)
        user_id, bot_id = self.bot_ids
        messages = [
            Message(
                id=m["ts"],
                # Convert Slack mrkdwn back to our local markdown form so pulled
                # content is diff-clean against local docs. See `mrkdwn.py`.
                content=(content := self._message_markdown(m, self.table_wrap)),
                # Slack bot_messages come back with `user: null` and `bot_id`
                # set; human messages carry `user`. Match either so our own
                # bot's posts are correctly marked editable.
                editable=(
                    (m.get("user") == user_id or (bot_id is not None and m.get("bot_id") == bot_id))
                    # A command for the watcher is the user's own, but not the draft's: never edited or deleted.
                    and not is_command(m, self._command_bot)
                ),
                # Sender fields for `SenderChangePolicy` mismatch detection.
                # `username` is only set on user-token posts with an override
                # (bot posts show the app's name via bot_profile — ignored
                # here since sender-change cascade is a user-token feature).
                # Slack renders icon_emoji to a URL on read, so we never
                # get emoji back — `sender_icon_emoji` stays None. See
                # `_sender_mismatch` for the "unverifiable" fallback.
                sender_username=m.get("username"),
                sender_icon_url=_slack_icon_url(m),
                reshape=self._stale_list(m, content),
                reactions=self._own_reactions(m),
            )
            for m in raw
        ]
        # In sync_linked mode, skip the OP (thread parent) — it's managed separately
        if self._skip_op and messages:
            messages = messages[1:]
        return messages

    @contextmanager
    def _staging_controls(self, state: SessionState) -> Iterator[None]:
        """Reading or syncing a staging thread: `slck watch`'s controls there (`thrds.watch`) aren't the draft's.

        A command reply (``@thrds push``) is read as someone else's message: `pull` leaves it out of the file, and
        `push` neither edits nor deletes it. The OP's 🟢 and 🔴 aren't own reactions: `pull` doesn't write them into
        its reactions line (which would carry a ready mark on to the posted message), and `push` neither removes them
        while converging that line nor adds them from it.
        """
        prev = self._controls, self._command_bot
        self._controls, self._command_bot = True, state.bot_user
        try:
            yield
        finally:
            self._controls, self._command_bot = prev

    def _observe_reactions(self, raw: list[dict]) -> None:
        for m in raw:
            self.observed_reactions[m["ts"]] = m.get("reactions") or []

    def others_reactions(self, ts: str) -> dict[str, list[str]] | None:
        """Others' reactions on message ``ts`` as last read (emoji name → usernames, in Slack's order), or ``None``
        if it wasn't read. A user whose name can't be resolved shows as their id. Slack lists only some of a
        popular reaction's users; the rest show as ``+N``."""
        if ts not in self.observed_reactions:
            return None
        user_id, _ = self.bot_ids
        out: dict[str, list[str]] = {}
        for r in self.observed_reactions[ts]:
            users = [u for u in r.get("users") or [] if u != user_id]
            names = [self._user_name_or_id(u) for u in users]
            listed = len(r.get("users") or [])
            if (count := r.get("count", listed)) > listed:
                names.append(f"+{count - listed}")
            if names:
                out[r["name"]] = names
        return out

    def _user_name_or_id(self, user_id: str) -> str:
        try:
            return self._resolve_user_name(user_id)
        except SlackApiError:
            return user_id

    def _own_reactions(self, raw: dict) -> tuple[str, ...]:
        """The names of the reactions this identity has on a raw message, in Slack's order; on a staged OP, not its
        ready mark (`_staging_controls`)."""
        user_id, _ = self.bot_ids
        names = tuple(r["name"] for r in raw.get("reactions") or [] if user_id in (r.get("users") or []))
        if self._controls and raw.get("thread_ts", raw["ts"]) == raw["ts"]:
            return tuple(n for n in names if not is_mark(n))
        return names

    def add_reaction(self, message_id: str, name: str) -> None:
        """React to ``message_id`` with ``name`` (``reactions:write``); already reacted is fine."""
        self._react("reactions.add", message_id, name, ok="already_reacted")

    def remove_reaction(self, message_id: str, name: str) -> None:
        """Remove this identity's ``name`` reaction from ``message_id``; already gone is fine."""
        self._react("reactions.remove", message_id, name, ok="no_reaction")

    def _react(self, endpoint: str, message_id: str, name: str, ok: str) -> None:
        try:
            self._request(endpoint, {"channel": self.channel, "timestamp": message_id, "name": name})
        except SlackApiError as e:
            if e.code == ok:
                return
            if e.code == "invalid_name":
                raise SlackApiError(endpoint, e.code, f"{endpoint}: no emoji named {name!r} in this workspace") from e
            if e.code == "missing_scope":
                raise SlackApiError(endpoint, e.code, f"{endpoint}: the token needs the `reactions:write` scope") from e
            raise

    def get_reactions(self, message_id: str) -> list[dict]:
        """Return the list of reactions on ``message_id`` (empty if none).

        Called by `sync` under `SenderChangePolicy` when
        ``lose_reactions_ok=False`` — cascade aborts if any target has
        reactions. Uses ``reactions.get`` which requires ``reactions:read``
        scope.
        """
        result = self._request("reactions.get", {
            "channel": self.channel,
            "timestamp": message_id,
        })
        return result.get("message", {}).get("reactions", []) or []

    def canonical(self, content: str) -> str:
        """``content`` as read-back would spell it after a post, for `core.sync`'s comparison: its tables in canonical
        form (`thrds.tableblock.canonical`), and links Slack would have made itself as their text
        (`thrds.mrkdwn.slack_canonical_links`), and the emoji images `pull` wrote as their ``:name:``
        (`thrds.mrkdwn.emoji_names`); everything else as is. A doc table padded for alignment, a link spelled
        ``[x.io](http://x.io)``, or a pulled ``![:org:](emoji-org.png)``, would otherwise never match read-back, and be
        re-edited every sync. A body with
        a list (`rich_lists`) is the round trip through its blocks: prose through `thrds.richblocks.canonical`, tables
        through `thrds.tableblock.canonical_table`. A raw client's content is wire mrkdwn, sent verbatim, and reads back
        as Markdown all the same: its canonical is `_message_markdown` of what `post` sends, so ``*x*``, ``<url|t>``
        and ``&gt;`` match their read-back instead of re-editing every unchanged message on every sync."""
        if self.raw:
            payload = self.message_payload(content)
            return self._message_markdown({"text": payload["text"], "blocks": payload.get("blocks")}, self.table_wrap)
        body, _ = split_trailing_images(content)
        segments = split_tables(body)
        if self._rich(segments):
            parts = [
                canonical_table(seg, wrap=self.table_wrap) if isinstance(seg, Table) else rich_canonical(seg)
                for seg in segments
            ]
            return "\n\n".join(p for p in parts if p) + content[len(body):]
        return slack_canonical_links(canonical_tables(emoji_names(body), wrap=self.table_wrap)) + content[len(body):]

    def _stale_list(self, msg: dict, content: str) -> bool:
        """Whether ``msg`` reads back as ``content``, which `post` / `edit` would now send with real lists, but holds
        none: its items are mrkdwn ``- `` lines, which Slack shows as literal hyphens (sent before `rich_lists`, or by
        hand without the composer's lists). Read-back can't tell the two apart, so `core.sync` would skip it forever;
        `Message.reshape` has it edited."""
        if self.raw:
            return False
        body, _ = split_trailing_images(content)
        return self._rich(split_tables(body)) and not _has_list_block(msg)

    def _rich(self, segments: list[str | Table]) -> bool:
        """Whether a body split by `split_tables` goes out as ``rich_text``: `rich_lists` is on and its prose has a list."""
        return self.rich_lists and any(isinstance(seg, str) and has_list(seg) for seg in segments)

    def post(
        self,
        content: str,
        thread_id: str | None = None,
        *,
        username: str | None = None,
        icon_url: str | None = None,
        icon_emoji: str | None = None,
        images: Sequence[Image] = (),
        raw: bool | None = None,
        broadcast: bool = False,
        metadata: dict | None = None,
        files: Sequence[str] = (),
        table_wrap: bool | None = None,
    ) -> Message:
        """
        Sender fields resolve message override → client default → unset.
        ``icon_url`` beats ``icon_emoji`` when both resolve (Slack accepts
        one or the other on ``chat.postMessage``). Requires the
        ``chat:write.customize`` scope on the token for any override to
        take effect; without it Slack silently ignores the fields.

        ``images`` are `Image` attachments (URL-first — a local-path-only
        image raises); they fold into ``content`` as trailing ``![alt](url)``
        lines and then lift to Block Kit image blocks like any such line, so the
        doc and the programmatic surface converge on the same wire payload.

        ``raw`` follows the same override → default precedence: ``None``
        (the default) inherits ``self.raw``; ``True`` / ``False`` overrides.
        When resolved to ``True``, ``content`` is sent verbatim as wire
        ``text`` (no ``to_slack()`` md→mrkdwn conversion) — for consumers
        already emitting Slack mrkdwn. See `specs/done/raw-mrkdwn-passthrough.md`.

        ``broadcast`` sends ``reply_broadcast: true`` on ``chat.postMessage``
        (Slack's "Also send to channel"): the reply still lives in the thread
        but a copy surfaces in the channel. It requires ``thread_id`` — Slack
        ignores the flag on a top-level message, so ``broadcast=True`` without
        one is a caller bug and **raises** ``ValueError``.
        See `specs/done/slack-reply-broadcast.md`.

        ``metadata`` is Slack message metadata (``{"event_type": …,
        "event_payload": {…}}``) sent with the post, for consumers that tag
        their messages to find them again (`find_by_metadata`). It wins over
        the per-content metadata `sync` sets.

        ``files`` are uploaded file ids (`upload`) to attach below the message.
        ``chat.postMessage`` takes no ``file_ids``, so they're attached by an
        `edit` right after the post; if that fails, `FilesNotAttachedError`
        (with the posted ``ts``) is raised. Files with a sender override
        (``username``, ``icon_emoji``, ``icon_url``, on the call or the client)
        raise `CustomSenderFilesError` before posting (Slack wouldn't show
        them).

        Markdown tables go out as ``table`` blocks between the body's ``section`` blocks (`_lift_blocks`);
        ``table_wrap`` overrides the client's default wrapping for them. A body with a list sends its prose as
        ``rich_text`` blocks instead of sections (`rich_lists`).
        """
        if files:
            msg_icon = icon_url is not None or icon_emoji is not None
            assert_files_attachable(
                username if username is not None else self.username,
                icon_emoji if msg_icon else self.icon_emoji,
                icon_url if msg_icon else self.icon_url,
            )
        if broadcast and thread_id is None:
            raise ValueError(
                "broadcast=True requires a thread_id: Slack's reply_broadcast "
                "('Also send to channel') only applies to a thread reply."
            )
        content = self._fold_images_into_content(content, images)
        data: dict = {"channel": self.channel, **self.message_payload(content, raw=raw, table_wrap=table_wrap)}
        resolved_username = username if username is not None else self.username
        if resolved_username is not None:
            data["username"] = resolved_username
        # Icon resolution treats icon_url + icon_emoji as a unit ("the icon"):
        # if the message sets EITHER, the client's icon is fully replaced —
        # otherwise the client's icon (either flavor) applies. This matches
        # the user's implicit intent ("I set icon_* on this msg, use that")
        # and diverges from the spec's field-by-field draft that would let
        # a client icon_url quietly override a msg icon_emoji. Within either
        # source (msg or client), icon_url beats icon_emoji if both are set.
        if icon_url is not None or icon_emoji is not None:
            if icon_url is not None:
                data["icon_url"] = icon_url
            else:
                data["icon_emoji"] = icon_emoji
        elif self.icon_url is not None or self.icon_emoji is not None:
            if self.icon_url is not None:
                data["icon_url"] = self.icon_url
            else:
                data["icon_emoji"] = self.icon_emoji
        overrides = [k for k in ("username", "icon_url", "icon_emoji") if k in data]
        if overrides and self.token.startswith("xoxp-"):
            # Slack honors sender customization only on bot tokens; on a user
            # token the fields are silently dropped, so a digest relying on a
            # custom name/avatar would quietly post as the human. Fail closed
            # (`specs/editable-image-blocks.md`, bot-token guard).
            raise ValueError(
                f"Sender override ({', '.join(overrides)}) requires a bot token "
                f"(xoxb-…): Slack ignores `chat.postMessage` sender customization "
                f"on user (xoxp-…) tokens. Use a bot token, or drop the override."
            )
        if thread_id is not None:
            data["thread_ts"] = thread_id
            if broadcast:
                data["reply_broadcast"] = True
        md = metadata if metadata is not None else self._metadata_for(content)
        if md is not None:
            data["metadata"] = md
        result = self._request("chat.postMessage", data)
        if files:
            try:
                self.edit(result["ts"], content, raw=raw, metadata=metadata, files=files, table_wrap=table_wrap)
            except Exception as e:
                raise FilesNotAttachedError(result["ts"]) from e
        # Return the ORIGINAL markdown as `content` — that's the local source
        # of truth, and callers (state.py, tests) compare against it directly.
        return Message(id=result["ts"], content=content)

    def message_payload(self, content: str, *, raw: bool | None = None, table_wrap: bool | None = None) -> dict:
        """The body `post` sends for ``content``: ``text``, ``blocks`` when it has any, and the unfurl flags. No
        channel, sender, thread or metadata, and nothing is sent; the version viewer shows it (`thrds.versions_view`).

        ``raw`` and ``table_wrap`` override the client's defaults, as on `post`."""
        resolved_raw = raw if raw is not None else self.raw
        # Raw consumers send wire mrkdwn verbatim — no image or table lifting either.
        body, image_refs = (content, []) if resolved_raw else split_trailing_images(content)
        segments = [] if resolved_raw else split_tables(body)
        tables = any(isinstance(seg, Table) for seg in segments)
        rich = self._rich(segments)
        wire = content if resolved_raw else _md_to_slack(_tables_as_text(segments) if tables else body)
        data: dict = {
            "text": wire,
            "unfurl_links": not self._suppress_unfurls,
            "unfurl_media": not self._suppress_unfurls,
        }
        if tables or rich:
            self._lift_blocks(data, content, wire, segments, image_refs, self.table_wrap if table_wrap is None else table_wrap, rich)
        else:
            self._attach_chrome(data, content, wire)
            if image_refs or len(wire) > SLACK_MESSAGE_LIMIT:
                self._lift_image_blocks(data, image_refs)
        return data

    def edit(
        self,
        message_id: str,
        content: str,
        *,
        images: Sequence[Image] = (),
        raw: bool | None = None,
        metadata: dict | None = None,
        files: Sequence[str] | None = None,
        table_wrap: bool | None = None,
    ) -> Message:
        """Edit ``message_id``'s text to ``content``.

        ``images`` mirror `post()` — URL-first `Image`s folded into ``content``
        as trailing ``![alt](url)`` lines and lifted to image blocks.

        ``raw`` matches `post()`'s semantics: ``None`` inherits ``self.raw``,
        else the boolean overrides. When resolved to ``True``, ``content``
        is sent as wire ``text`` verbatim (no ``to_slack()`` conversion).
        See `specs/done/raw-mrkdwn-passthrough.md`.

        ``metadata`` mirrors `post()`: sent with the update (Slack keeps a
        message's existing metadata when an update omits it).

        ``files`` are uploaded file ids (`upload`) attached below the message,
        sent as ``file_ids``: they replace its attached files. ``None`` leaves
        them as they were and ``[]`` detaches them; a detached file still
        exists until `delete_file`. Only an attached file offers Download /
        Save on Slack's phone apps (an image block doesn't). See the TS
        branch's `specs/done/slack-file-replace.md`.

        Attaching files from a client with a sender override raises
        `CustomSenderFilesError` before writing: its posts carry the override,
        and Slack shows no files on those. Otherwise the update's response is
        checked: if its ``message`` is a ``bot_message``, or lists files
        without all of the new ones, the edit landed but the files didn't, and
        it raises `CustomSenderFilesError` (with ``ts``).

        Tables, lists and ``table_wrap`` mirror `post()`. An edit whose content has no tables, lists, images or
        over-long text sends ``blocks: []``, which removes any live ones.
        """
        if files:
            assert_files_attachable(self.username, self.icon_emoji, self.icon_url)
        content = self._fold_images_into_content(content, images)
        resolved_raw = raw if raw is not None else self.raw
        body, image_refs = (content, []) if resolved_raw else split_trailing_images(content)
        segments = [] if resolved_raw else split_tables(body)
        tables = any(isinstance(seg, Table) for seg in segments)
        rich = self._rich(segments)
        wire = content if resolved_raw else _md_to_slack(_tables_as_text(segments) if tables else body)
        data: dict = {
            "channel": self.channel,
            "ts": message_id,
            "text": wire,
            "unfurl_links": not self._suppress_unfurls,
            "unfurl_media": not self._suppress_unfurls,
        }
        if tables or rich:
            self._lift_blocks(data, content, wire, segments, image_refs, self.table_wrap if table_wrap is None else table_wrap, rich)
        else:
            self._attach_chrome(data, content, wire)
            if image_refs or len(wire) > SLACK_MESSAGE_LIMIT:
                self._lift_image_blocks(data, image_refs)
            elif not resolved_raw and "blocks" not in data:
                # Declarative blocks: `chat.update` leaves existing blocks in
                # place unless told otherwise, so an edit that drops the doc's
                # image lines or tables must explicitly clear the live blocks.
                data["blocks"] = []
        md = metadata if metadata is not None else self._metadata_for(content)
        if md is not None:
            data["metadata"] = md
        if files is not None:
            data["file_ids"] = list(files)
        result = self._request("chat.update", data)
        if files:
            echoed = (result or {}).get("message")
            if isinstance(echoed, dict):
                shown = echoed.get("files")
                shown_ids = None if shown is None else {f.get("id") for f in shown}
                if echoed.get("subtype") == "bot_message" or (shown_ids is not None and not set(files) <= shown_ids):
                    name = echoed.get("username")
                    raise CustomSenderFilesError(None if name is None else f'username "{name}"', message_id)
        return Message(id=message_id, content=content)

    def _attach_chrome(self, data: dict, content: str, wire: str) -> None:
        """Render this content's staging chrome into the outgoing payload.

        Two shapes, chosen by whether the thread is finalized:

        * **draft** — chrome is a trailing line appended to ``wire``, after
          md→mrkdwn conversion so the converter never sees it, mirroring
          `split_chrome` running before the reverse. The message stays a plain
          text message, so it stays editable in Slack.
        * **finalized** — chrome becomes a ``context`` block under a ``section``
          body. Slack strips the Edit affordance from any message carrying
          blocks, which is a liability for a draft and exactly the point for a
          thread that has already gone out: the staged copy visibly locks, and
          `reopen` is the only way back.

        Every message in a staging sync is sent with an explicit ``blocks``,
        even an empty one: `chat.update` leaves existing blocks in place unless
        told otherwise, so a thread that got reopened would stay locked.

        A footer that wouldn't fit under Slack's message limit is dropped, and
        a body over the per-section limit stays a text message rather than
        being split mid-mrkdwn — a complete body beats the affordance.
        """
        if self._chrome_by_content is None:
            return
        data["blocks"] = []
        footer = self._chrome_by_content.get(content)
        if not footer:
            return
        if content in self._finalized_content and len(wire) <= SLACK_SECTION_LIMIT:
            data["blocks"] = [
                {"type": "section", "text": {"type": "mrkdwn", "text": wire}},
                {"type": "context", "elements": [{"type": "mrkdwn", "text": footer}]},
            ]
            return
        if len(wire) + len(footer) + 2 > SLACK_MESSAGE_LIMIT:
            return
        data["text"] = f"{wire}\n\n{footer}"

    def _fold_images_into_content(self, content: str, images: 'Sequence[Image]') -> str:
        """Append `Image`s to ``content`` as trailing image lines — Slack's
        canonical, idempotent form (image blocks that round-trip on read-back).

        A ``url`` image folds to ``![alt](url){bust?}``. A local-``path`` image
        (no url) is content-addressed but stays **renderable and readable**: it
        folds to ``![alt](<path>#thrds_sha=<sha>)`` — the URL is the real file
        path (so a viewer shows it; the ``#…`` fragment is client-only and
        stripped before fetch), and the sha makes a bytes change a content diff
        (re-upload iff changed). ``url`` wins when an image carries both."""
        if not images:
            return content
        lines = []
        for im in images:
            if im.url is not None:
                lines.append(image_line(ImageRef(alt=im.alt, url=im.url, bust=im.bust)))
                continue
            path = Path(im.path)
            if path.suffix.lower() not in _UPLOAD_SUFFIXES:
                raise ValueError(
                    f"Slack image upload supports {sorted(_UPLOAD_SUFFIXES)} only; "
                    f"got {path.name!r}"
                )
            sha = _image_sha(path.read_bytes())
            lines.append(image_line(ImageRef(alt=im.alt, url=upload_marker(str(im.path), sha))))
        # `\n\n` between body and each image line — matches `_message_markdown`'s
        # read-back reconstruction, so a converge is a no-op.
        extra = "\n\n".join(lines)
        return f"{content}\n\n{extra}" if content else extra

    def upload(
        self,
        name: str,
        data: bytes | str,
        *,
        channel: str | None = None,
        initial_comment: str | None = None,
        thread_ts: str | None = None,
        title: str | None = None,
        alt_text: str | None = None,
        processed: bool | float | None = None,
        poll_interval: float = 0.5,
    ) -> str:
        """Upload a file (``files.getUploadURLExternal``, the bytes,
        ``files.completeUploadExternal``) and return its id. A ``str`` is sent
        as UTF-8.

        Unshared unless ``channel`` is given (with ``initial_comment`` /
        ``thread_ts``), which posts a file message. Attach an unshared file to
        a message with ``edit(..., files=[id])``, or reference it from an
        ``image`` block (``slack_file: {id}``).

        ``processed`` waits until Slack has processed the file (`is_processed`:
        a ``mimetype``, and thumbnails for an image), polling ``files.info``,
        which needs ``files:read``. On by default for an unshared upload: until
        then an image block on it fails with ``invalid_blocks``, and an attached
        one renders on phones as a generic file icon rather than inline. Off by
        default with ``channel``: Slack's own file message shows the file once
        it's processed. It took ~0.5 s for a 12 KB PNG and ~4.6 s for 3 MB
        (disky, 2026-11). ``True`` polls every ``poll_interval`` (0.5 s) for up
        to 30 s; a number is the timeout in seconds; ``False`` skips the wait.
        Past it, `FileNotProcessedError`, deleting the file if it's unshared.
        Without ``files:read`` the wait fails at once, saying so (and deleting
        an unshared file).

        The bytes POST is retried (3 times, exponential from 1 s, or
        ``Retry-After``) on a 429, a 5xx, a timeout or a dropped connection:
        safe, since nothing exists until ``completeUploadExternal``.
        """
        body = data.encode() if isinstance(data, str) else data
        request = {"filename": name, "length": str(len(body))}
        if alt_text is not None:
            request["alt_txt"] = alt_text
        up = self._request("files.getUploadURLExternal", request)
        file_id = up["file_id"]
        self._send_upload(up["upload_url"], body)
        entry = {"id": file_id}
        if title is not None:
            entry["title"] = title
        done: dict = {"files": [entry]}
        if channel is not None:
            done["channel_id"] = channel
            if initial_comment is not None:
                done["initial_comment"] = initial_comment
            if thread_ts is not None:
                done["thread_ts"] = thread_ts
        self._request("files.completeUploadExternal", done)
        if processed is None:
            processed = channel is None
        if processed:
            timeout = 30.0 if processed is True else float(processed)
            start = time.monotonic()

            def discard() -> bool:
                """Delete an unshared upload nothing can use; whether that worked."""
                if channel is not None:
                    return False
                try:
                    self.delete_file(file_id)
                    return True
                except Exception:
                    return False

            def info() -> dict:
                try:
                    return self.file_info(file_id)
                except SlackApiError as e:
                    if e.code != "missing_scope":
                        raise
                    deleted = " (deleted the upload)" if discard() else ""
                    raise SlackApiError("files.info", e.code, (
                        f"upload: waiting for Slack to process {file_id} (files.info) needs files:read on this "
                        f"token; add the scope, or pass processed=False{deleted}"
                    )) from e

            # Bounded by polls as well as time, so a patched-out clock can't spin.
            max_polls = int(timeout / poll_interval) + 1
            poll = 1
            while not is_processed(info()):
                waited = time.monotonic() - start
                if poll >= max_polls or waited + poll_interval > timeout:
                    raise FileNotProcessedError(file_id, round(waited, 3), discard())
                time.sleep(poll_interval)
                poll += 1
        return file_id

    def _send_upload(self, url: str, body: bytes, retries: int = 3) -> None:
        """POST an upload's bytes to its ``upload_url``, retrying a 429, a
        5xx, a timeout or a dropped connection (the same bytes to the same
        URL, so sending twice is safe), 1, 2, 4… s apart."""
        def parse(resp: _http.Response) -> None:
            if resp.status == 429:
                raise _http.Retryable(f"HTTP 429: {resp.snippet()}", resp.retry_after())
            if resp.status >= 400:
                raise SlackApiError("upload_url", f"http_{resp.status}")

        try:
            _http.send(
                "POST", url, parse, body=body, attempts=retries + 1,
                sleep=lambda t: time.sleep(t), wait=lambda attempt: 2.0 ** attempt,
            )
        except _http.Exhausted as e:
            raise _api_error("upload_url", e) from e

    def attached_files(self, ts: str) -> list[tuple[str, str | None]]:
        """Message ``ts``'s attached files as ``(id, content hash)`` pairs,
        the hash from its ``thrds_files`` metadata when that lines up (else
        ``None``). Needs a history scope."""
        return self._attached(self._raw_message(ts))

    def _raw_message(self, ts: str) -> dict:
        """Message ``ts`` as Slack returns it (``{}`` if it isn't there)."""
        result = self._request("conversations.replies", {
            "channel": self.channel, "ts": ts, "limit": 1, "include_all_metadata": True,
        })
        msgs = result.get("messages") or []
        return msgs[0] if msgs and msgs[0].get("ts") == ts else {}

    @staticmethod
    def _attached(m: dict) -> list[tuple[str, str | None]]:
        ids = [f["id"] for f in m.get("files", []) if isinstance(f.get("id"), str)]
        hashes = ((m.get("metadata") or {}).get("event_payload") or {}).get(FILE_HASHES)
        aligned = isinstance(hashes, list) and len(hashes) == len(ids) and all(isinstance(h, str) for h in hashes)
        return [(i, hashes[n] if aligned else None) for n, i in enumerate(ids)]

    def replace_files(
        self,
        ts: str,
        files: Sequence[FileSpec | tuple[str, bytes | str]],
        content: str,
        *,
        raw: bool | None = None,
        metadata: dict | None = None,
        previous: Sequence[tuple[str, str | None]] | None = None,
    ) -> FilesSwap:
        """Keep the files attached to message ``ts`` current (the hourly-card
        pattern, for one file or several):

        1. Each file is hashed (`hash53_bytes`). One whose bytes the message
           already has is reused (matched by hash, not position); the rest are
           uploaded, waiting until Slack has processed them. If an upload
           fails, this run's uploads are deleted and the error re-raised.
        2. The message is edited to ``content`` with exactly those files, in
           order, and their hashes stamped into its metadata
           (``thrds_files``, merged into ``metadata``).
        3. Files it no longer has are deleted, only after the edit succeeded
           (already gone is fine; other failures land in ``undeleted``).

        ``previous`` (``(id, hash or None)`` pairs) defaults to what the
        message has (`attached_files`, a history scope). An edit Slack
        definitely refused deletes this run's uploads; one that may have
        landed (timeout, 5xx) keeps them. Either way it raises
        `FileSwapError` with their ids, or re-raises as-is if nothing was
        uploaded.

        A client with a sender override, or a message read back as
        ``bot_message``, raises `CustomSenderFilesError` before uploading. One
        only the update's response reveals raises it after, as `FileSwapError`'s
        cause, with this run's uploads deleted.
        """
        specs = [f if isinstance(f, FileSpec) else FileSpec(*f) for f in files]
        target = self._raw_message(ts) if previous is None else None
        if specs:
            assert_files_attachable(self.username, self.icon_emoji, self.icon_url, target)
        bodies = [s.data.encode() if isinstance(s.data, str) else s.data for s in specs]
        hashes = [hash53_bytes(b) for b in bodies]
        unused = list(self._attached(target) if target is not None else previous)
        ids: list[str | None] = []
        for h in hashes:
            hit = next((n for n, (_, ph) in enumerate(unused) if ph is not None and ph == h), None)
            ids.append(None if hit is None else unused.pop(hit)[0])
        uploaded: list[str] = []

        def clean_up() -> bool:
            ok = True
            for fid in uploaded:
                try:
                    self.delete_file(fid)
                except Exception:
                    ok = False
            return ok

        try:
            for n, (spec, body) in enumerate(zip(specs, bodies)):
                if ids[n] is None:
                    fid = self.upload(spec.name, body, title=spec.title, alt_text=spec.alt_text)
                    ids[n] = fid
                    uploaded.append(fid)
        except Exception:
            clean_up()
            raise
        file_ids = [i for i in ids if i is not None]
        md = metadata or {}
        stamped = {
            "event_type": md.get("event_type", "thrds"),
            "event_payload": {**(md.get("event_payload") or {}), FILE_HASHES: hashes},
        }
        try:
            self.edit(ts, content, raw=raw, metadata=stamped, files=file_ids)
        except Exception as e:
            if not uploaded:
                raise
            deleted = _definitely_not_attached(e) and clean_up()
            raise FileSwapError(uploaded, deleted) from e
        swap = FilesSwap(file_ids=file_ids, uploaded=uploaded)
        kept = set(file_ids)
        for old, _ in unused:
            if old in kept:
                continue
            try:
                self.delete_file(old)
                swap.deleted.append(old)
            except Exception as e:
                swap.undeleted.append((old, e))
        return swap

    def replace_file(
        self,
        ts: str,
        name: str,
        data: bytes | str,
        content: str,
        *,
        raw: bool | None = None,
        metadata: dict | None = None,
        previous: Sequence[tuple[str, str | None]] | None = None,
        alt_text: str | None = None,
        title: str | None = None,
    ) -> FilesSwap:
        """`replace_files` with one file (``.file_id`` is its id)."""
        return self.replace_files(
            ts, [FileSpec(name, data, title=title, alt_text=alt_text)], content,
            raw=raw, metadata=metadata, previous=previous,
        )

    def file_info(self, file_id: str) -> dict:
        """A file's ``files.info`` record (``mimetype``, ``name``, ``shares``, …)."""
        return self._request("files.info", {"file": file_id})["file"]

    def delete_file(self, file_id: str) -> None:
        """Delete a file (``files.delete``), e.g. the one an edit just
        replaced. A file that's already gone is fine."""
        try:
            self._request("files.delete", {"file": file_id})
        except SlackApiError as e:
            if e.code not in ("file_not_found", "file_deleted"):
                raise

    def _upload_file(self, path: Path) -> str:
        """Upload ``path`` to Slack and return its ``file_id``. The file is
        created workspace-side owned by the bot, not posted to any channel: an
        image block surfaces it by id, so this waits until Slack has processed
        it (before that, a ``slack_file`` block fails with ``invalid_blocks``)."""
        return self.upload(path.name, path.read_bytes())

    def _upload_cached(self, sha: str, path: str) -> str:
        """`file_id` for image ``sha`` at ``path``, uploading once per push."""
        if sha not in self._uploaded_file_ids:
            self._uploaded_file_ids[sha] = self._upload_file(Path(path))
        return self._uploaded_file_ids[sha]

    def _lift_image_blocks(self, data: dict, images: list[ImageRef]) -> None:
        """Render trailing `![alt](url)` doc lines as Block Kit `image` blocks,
        and send a body over `SLACK_MESSAGE_LIMIT` as ``section`` blocks
        (``images`` empty), so a caller only meets the per-section and
        per-message block limits, never the 4,000 on ``text``.

        The message goes out as blocks (`section` body + `image`s) because an
        attached file can't be edited but an image block's URL can — see
        `specs/editable-image-blocks.md`. Placement interplay with staging
        chrome (`_attach_chrome` ran first):

        * no chrome → ``[*section_blocks(text), *images]``: one section, or
          several split at blank lines past `SLACK_SECTION_LIMIT`; the flat
          ``text`` stays as the notification fallback, capped by
          `fallback_text` (Slack rejects ``text`` over 4,000 even beside blocks).
          Outside a staging sync a paragraph over the section limit splits at
          its line breaks (``section_blocks(lines=True)``); in a sync, whose
          pull reads the message back into the doc, it raises instead, since
          that split would read back as a paragraph break.
        * draft chrome → the footer is already folded into ``data["text"]``;
          the section carries that folded text so the chrome stays visible,
          and the flat-text fallback keeps `_live_chrome` reporting draft.
          (`_message_markdown` strips it back out of the section on pull.)
        * finalized chrome → images slot between the existing section and its
          `context` footer.
        """
        text = data["text"]
        if not text.strip():
            raise ValueError(
                "Message is only image lines; Slack needs body text alongside "
                "image blocks — add at least one line"
            )
        img_blocks = self._image_blocks(images)
        existing = data.get("blocks")
        if existing:
            head = [b for b in existing if b.get("type") != "context"]
            tail = [b for b in existing if b.get("type") == "context"]
            data["blocks"] = [*head, *img_blocks, *tail]
        else:
            data["blocks"] = [*section_blocks(text, lines=self._chrome_by_content is None), *img_blocks]
            data["text"] = fallback_text(text)
        if len(data["blocks"]) > SLACK_BLOCKS_LIMIT:
            raise ValueError(f"Message has {len(data['blocks'])} blocks, over Slack's {SLACK_BLOCKS_LIMIT}")

    def _image_blocks(self, images: list[ImageRef]) -> list[dict]:
        """``images`` as ``image`` blocks: a URL's, or a lazily uploaded file's (`slack_file_block`)."""
        token = bust_token()
        return [
            slack_file_block(ref, self._upload_cached(upload_sha(ref), upload_path(ref)))
            if is_upload_ref(ref) else image_to_block(ref, token)
            for ref in images
        ]

    def _lift_blocks(
        self,
        data: dict,
        content: str,
        wire: str,
        segments: list[str | Table],
        images: list[ImageRef],
        wrap: bool,
        rich: bool,
    ) -> None:
        """Send a body with Markdown tables or lists as blocks, in doc order: prose as ``section`` blocks
        (`section_blocks`), or with ``rich`` as one ``rich_text`` block per segment (`thrds.richblocks.block`), each
        table as a ``table`` block (`thrds.tableblock.to_block`, ``wrap`` its default wrapping), then trailing
        ``image`` blocks. ``text`` is ``wire`` (mrkdwn, tables as pipe lines), capped by `fallback_text`. See
        `specs/done/slack-tables.md` and `specs/done/slack-rich-text-lists.md`.

        Staging chrome lands where `_attach_chrome` and `_lift_image_blocks` put it: a finalized thread's footer is a
        ``context`` block after everything; a draft's is folded into the last ``section`` (or a section of its own
        after a closing table or a ``rich_text`` block) and appended to ``text``, where `_live_chrome` reads it. A
        message with blocks shows no Edit in Slack, so a draft with a table or a list locks, as a draft with images
        does.

        Raises ``ValueError`` past a table's limits (naming it, ``Table 2 has …``), the section limit, or
        `SLACK_BLOCKS_LIMIT`."""
        footer = None if self._chrome_by_content is None else self._chrome_by_content.get(content)
        finalized = content in self._finalized_content
        blocks: list[dict] = []
        n = 0
        for seg in segments:
            if isinstance(seg, Table):
                n += 1
                blocks.append(table_to_block(seg, wrap=wrap, name=f"Table {n}"))
            elif rich:
                blocks.append(rich_text_block(seg))
            else:
                blocks.extend(section_blocks(_md_to_slack(seg), lines=self._chrome_by_content is None))
        text = wire
        if footer and not finalized:
            last = blocks[-1] if blocks else None
            if last is not None and last["type"] == "section" and len(last["text"]["text"]) + 2 + len(footer) <= SLACK_SECTION_LIMIT:
                blocks[-1] = {"type": "section", "text": {"type": "mrkdwn", "text": f'{last["text"]["text"]}\n\n{footer}'}}
            else:
                blocks.append({"type": "section", "text": {"type": "mrkdwn", "text": footer}})
            text = f"{wire}\n\n{footer}"
        blocks.extend(self._image_blocks(images))
        if footer and finalized:
            blocks.append({"type": "context", "elements": [{"type": "mrkdwn", "text": footer}]})
        if len(blocks) > SLACK_BLOCKS_LIMIT:
            raise ValueError(f"Message has {len(blocks)} blocks, over Slack's {SLACK_BLOCKS_LIMIT}")
        data["blocks"] = blocks
        data["text"] = fallback_text(text)

    def permalink(self, message_ts: str, channel: str | None = None) -> str:
        """Get a permalink URL for a Slack message."""
        result = self._request("chat.getPermalink", {
            "channel": channel if channel is not None else self.channel,
            "message_ts": message_ts,
        })
        return result["permalink"]

    def delete(self, message_id: str, orphans_ok: bool = False) -> None:
        if not orphans_ok:
            result = self._request("conversations.replies", {
                "channel": self.channel,
                "ts": message_id,
            })
            replies = result.get("messages", [])
            if len(replies) > 1:
                raise OrphanedRepliesError(message_id, len(replies) - 1)
        self._request("chat.delete", {
            "channel": self.channel,
            "ts": message_id,
        })

    def sync(
        self,
        thread: Thread,
        thread_ts: str | None = None,
        dry_run: bool = False,
        pace: float = 0.4,
        jitter: float = 0.0,
        suppress_unfurls: bool = True,
        metadata: dict[str, dict] | None = None,
        only_ts: set[str] | None = None,
        reactions: Sequence[Sequence[str] | None] | None = None,
    ) -> SyncResult:
        """Sync a thread to the desired state.

        Args:
            metadata: Optional dict mapping message content → Slack metadata.
                Each matching message gets the metadata dict passed on post/edit.

                Example::

                    metadata={
                        crash_text: {
                            "event_type": "new_crash",
                            "event_payload": {"ACCID": "123"},
                        },
                    }
            only_ts: Restrict the reconcile to these message ts; everything
                else in the thread — including our own token's messages — is
                preserved in place like a foreign message. See
                ``SyncOptions.only_ids``.
            reactions: This identity's own reactions each message should
                have, converged after the content; see
                ``SyncOptions.reactions`` and `thrds.reactions`.
        """
        self._suppress_unfurls = suppress_unfurls
        self._metadata_by_content = metadata
        # Fresh per-push upload de-dup cache.
        self._uploaded_file_ids = {}
        # Slack carries images in content (image blocks that round-trip on
        # read-back), so fold any `Msg.images` into content up front: the
        # reconcile then diffs content that matches the read-back and stays
        # idempotent. Bare-str and image-free messages are untouched.
        if any(isinstance(m, Msg) and m.images for m in thread.messages):
            thread = replace(thread, messages=[
                replace(m, content=self._fold_images_into_content(m.content, m.images), images=())
                if isinstance(m, Msg) and m.images else m
                for m in thread.messages
            ])
        try:
            return sync(
                client=self,
                desired=thread,
                thread_id=thread_ts,
                options=SyncOptions(
                    dry_run=dry_run,
                    pace=pace,
                    jitter=jitter,
                    suppress_unfurls=suppress_unfurls,
                    only_ids=only_ts,
                    reactions=reactions,
                ),
            )
        finally:
            self._metadata_by_content = None

    @staticmethod
    def _bullet(section: Section, url: str) -> str:
        """A Markdown bullet with a linked bold title: a real bullet through `rich_lists`, ``*<url|title>*`` in mrkdwn."""
        return f"- **[{section.title}]({url})** — {section.summary}"

    def _detail_url_placeholder(self) -> str:
        """Placeholder URL sized to bound real Slack permalink lengths.

        Real permalinks (workspace + channel + thread + cid params) typically
        run ~110-140 chars; 180 is a safe upper bound so phase-4 real-URL
        packing produces at most the phase-1 message count. Any residual
        mismatch is caught by the ``strict=True`` zip in phase 4.
        """
        return "x" * 180

    def sync_linked(
        self,
        linked: LinkedThread,
        thread_ts: str | None = None,
        dry_run: bool = False,
        pace: float = 0.4,
        jitter: float = 0.0,
        suppress_unfurls: bool = True,
    ) -> LinkedSyncResult:
        """Sync a linked summary thread.

        In Slack, the thread parent (OP) is the first message in
        conversations.replies. This method manages the OP separately
        (setting it to summary_prefix) and syncs bullets + details
        as thread replies starting at index 1.
        """
        placeholder = self._detail_url_placeholder()

        # Build summary bullets WITHOUT the prefix (prefix goes to OP)
        linked_replies = LinkedThread(
            summary_prefix="",
            sections=linked.sections,
            summary_suffix=linked.summary_suffix,
        )

        # Phase 1: Build detail + summary messages with placeholder links
        detail_msgs, section_starts = build_detail_messages(linked.sections, SLACK_MESSAGE_LIMIT)
        placeholder_urls = [placeholder] * len(linked.sections)
        summary_msgs, partition = build_summary_partition(linked_replies, placeholder_urls, SLACK_MESSAGE_LIMIT, bullet_fn=self._bullet)

        n_summary = len(summary_msgs)
        all_reply_msgs = summary_msgs + detail_msgs

        # Phase 2: Handle the OP separately, then sync replies
        if thread_ts is None:
            # New thread: post OP with summary_prefix
            if not dry_run:
                op_content = linked.summary_prefix or " "
                op = self.post(op_content)
                thread_ts = op.id
            else:
                thread_ts = "<new>"
        elif linked.summary_prefix and not dry_run:
            # Existing thread: edit OP with summary_prefix
            self.edit(thread_ts, linked.summary_prefix)

        # Sync reply messages (skip OP in list_messages)
        self._skip_op = True
        try:
            result = self.sync(
                Thread(messages=all_reply_msgs),
                thread_ts=thread_ts,
                dry_run=dry_run,
                pace=pace,
                jitter=jitter,
                suppress_unfurls=suppress_unfurls,
            )
        finally:
            self._skip_op = False

        if dry_run:
            return LinkedSyncResult(
                thread_id=thread_ts,
                summary_ids=result.message_ids[:n_summary],
                detail_ids=result.message_ids[n_summary:],
                section_detail_ids={},
            )

        tid = result.thread_id
        detail_ids = result.message_ids[n_summary:]
        summary_ids = result.message_ids[:n_summary]

        # Phase 3: Resolve real permalinks and build links
        section_detail_map: dict[str, str] = {}
        real_links: list[str] = []
        for i, section in enumerate(linked.sections):
            if i > 0 and pace > 0:
                time.sleep(pace + random.uniform(0, jitter))
            detail_idx = section_starts[i]
            detail_msg_id = detail_ids[detail_idx]
            section_detail_map[section.title] = detail_msg_id
            real_links.append(self.permalink(detail_msg_id))

        # Phase 4: Rebuild each phase-1 message with real URLs, preserving the
        # partition — this keeps the message count constant regardless of real
        # vs placeholder URL length, so the strict-zip below is an invariant
        # assertion (unreachable absent a bug in `build_summary_partition`),
        # not a common-case failure mode.
        final_summaries = render_summary_from_partition(linked_replies, real_links, partition, bullet_fn=self._bullet)
        if len(final_summaries) != len(summary_ids):
            raise RuntimeError(
                f"sync_linked phase-4 render yielded {len(final_summaries)} summary messages, "
                f"phase-1 posted {len(summary_ids)}; partition invariant violated."
            )
        for j, msg in enumerate(final_summaries):
            if len(msg) > SLACK_MESSAGE_LIMIT:
                raise RuntimeError(
                    f"sync_linked phase-4 message {j} rendered to {len(msg)} chars "
                    f"(limit {SLACK_MESSAGE_LIMIT}); real permalinks longer than "
                    "`_detail_url_placeholder` upper bound — bump the placeholder."
                )
        for i, (msg_id, content) in enumerate(zip(summary_ids, final_summaries, strict=True)):
            if i > 0 and pace > 0:
                time.sleep(pace + random.uniform(0, jitter))
            self.edit(msg_id, content)

        return LinkedSyncResult(
            thread_id=tid,
            summary_ids=summary_ids,
            detail_ids=detail_ids,
            section_detail_ids=section_detail_map,
        )

    # --- Cross-thread ref resolution (phase-2 placeholder / phase-3 real URL) ---
    def _prepare_doc_for_refs(self, doc: Doc, dry_run: bool) -> Doc:
        """Validate refs and return a Doc suitable for phase-2 posting.

        With refs and not dry-run: every ``[text](#slug)`` replaced with a
        180-char placeholder URL, so real permalinks (~110-140 chars) fit
        into the same message slot on the phase-3 rewrite. Every message
        is length-checked post-substitution — an over-limit failure here
        beats a mid-sync `chat.postMessage` "message too long".

        Dry-run passes the doc through unchanged (nothing gets posted, and
        the user reviewing the plan reads the raw `#slug` form more easily
        than 180 chars of `x`).
        """
        validate_refs(doc)
        if dry_run or not doc_has_refs(doc):
            return doc
        substituted = substitute_doc_refs(doc, lambda _slug: PLACEHOLDER_URL)
        # Length check on every message; identify offenders precisely.
        if substituted.preamble is not None and len(substituted.preamble) > SLACK_MESSAGE_LIMIT:
            raise ValueError(
                f"preamble is {len(substituted.preamble)} chars after ref-placeholder "
                f"substitution (limit {SLACK_MESSAGE_LIMIT}); shorten or split it."
            )
        for thread in substituted.threads:
            for i, m in enumerate(thread.messages):
                if len(m.content) > SLACK_MESSAGE_LIMIT:
                    raise ValueError(
                        f"thread {thread.slug!r} msg {i} is {len(m.content)} chars after "
                        f"ref-placeholder substitution (limit {SLACK_MESSAGE_LIMIT}); "
                        "shorten or split it."
                    )
        return substituted

    def _resolve_and_edit_refs(
        self,
        doc: Doc,
        channel: str,
        preamble_ts: str | None,
        thread_ts_by_slug: dict[str, str],
        state: SessionState,
        pace: float,
        jitter: float,
        suppress_unfurls: bool,
        frontmatter_by_slug: dict[str, Frontmatter] | None = None,
    ) -> None:
        """Phase-3: fetch permalinks + re-sync messages containing refs.

        The re-sync per thread (or preamble) delegates back to `core.sync`,
        which lists existing messages, diffs against the real-URL desired
        content, and edits only the messages whose content actually changed
        (the ref-containing ones). Threads/preamble without refs are skipped.

        Assumes `self.channel` is already set to ``channel`` by the caller.
        """
        if not doc_has_refs(doc):
            return
        # Build slug → real permalink via chat.getPermalink on each OP.
        permalinks = {slug: self.permalink(ts) for slug, ts in thread_ts_by_slug.items()}
        real_doc = substitute_doc_refs(doc, lambda slug: permalinks[slug])
        # Phase-3 rewrites OP content, which is how chrome is keyed — rebind
        # before the re-sync so a ref-carrying OP keeps its chrome.
        self._register_chrome(real_doc.threads)

        # Preamble: only re-sync if it had refs.
        if doc.preamble is not None and preamble_ts is not None:
            from .refs import CROSS_REF_RE
            if CROSS_REF_RE.search(doc.preamble):
                self._sync_preamble(
                    real_doc.preamble,
                    preamble_ts,
                    state,
                    dry_run=False,
                    pace=pace,
                    jitter=jitter,
                    suppress_unfurls=suppress_unfurls,
                    delete_on_absent=False,  # phase-3 never deletes
                )

        for thread, real_thread in zip(doc.threads, real_doc.threads, strict=True):
            if not thread_has_refs(thread):
                continue
            self._sync_doc_thread(
                real_thread,
                thread_ts_by_slug[thread.slug],
                state,
                dry_run=False,
                pace=pace,
                jitter=jitter,
                suppress_unfurls=suppress_unfurls,
                frontmatter=(frontmatter_by_slug or {}).get(thread.slug),
            )

    # --- Doc-level sync (multi-thread) ---
    def create_private_channel(self, name: str) -> str:
        """Create a private channel with ``name`` and return its channel_id.

        The Slack API may lowercase / rewrite invalid chars in the name; the
        returned ID (not the name) is the durable handle to record in state.
        Requires the token to have ``groups:write``.
        """
        result = self._request("conversations.create", {
            "name": name,
            "is_private": True,
        })
        return result["channel"]["id"]

    def self_dm(self) -> str:
        """The token owner's self-DM: ``conversations.open`` with their own user id, or, for a token without
        ``im:write``, the DM in ``users.conversations`` whose ``user`` is theirs (``im:read``).

        Where many people draft a post, and a staging channel that needs no setup (`slck init -s dm`,
        `specs/done/self-dm-staging.md`). A bot has no self-DM, so this needs a user token; reading the DM back needs
        ``im:history``.
        """
        user_id, bot_id = self.bot_ids
        if bot_id is not None:
            raise ValueError("a bot token has no self-DM; self-DM staging needs a user token (xoxp-…)")
        try:
            return self._request("conversations.open", {"users": user_id})["channel"]["id"]
        except SlackApiError as e:
            if e.code != "missing_scope":
                raise
        cursor: str | None = None
        while True:
            try:
                r = self._request(
                    "users.conversations",
                    {"types": "im", "limit": 200, **({"cursor": cursor} if cursor else {})},
                )
            except SlackApiError as e:
                if e.code != "missing_scope":
                    raise
                raise ValueError("finding your self-DM needs the token to have `im:write` or `im:read`") from e
            for c in r.get("channels", []):
                if c.get("user") == user_id:
                    return c["id"]
            cursor = (r.get("response_metadata") or {}).get("next_cursor")
            if not cursor:
                raise ValueError(f"no self-DM among this token's DMs ({user_id}); open it once in Slack")

    def is_ours(self, raw: dict) -> bool:
        """Whether this token wrote the raw message ``raw``: the messages ``chat.update`` and ``chat.delete`` allow."""
        user_id, bot_id = self.bot_ids
        return raw.get("user") == user_id or (bot_id is not None and raw.get("bot_id") == bot_id)

    def read_thread(self, channel: str, ts: str) -> DocThread:
        """The thread rooted at ``ts`` in ``channel``, read back as `pull` reads a staging thread: each message's body
        as local Markdown, staging chrome removed, ``author`` set on messages this token didn't write.

        What `slck thread -m` prints. A session's `pull` also turns permalinks to its own threads back into
        ``#slug`` links and custom emoji into image files; outside a session there's nothing to resolve them against.
        """
        prev, self.channel = self.channel, channel
        try:
            return DocThread(messages=self._pull_thread_docmessages(ts))
        finally:
            self.channel = prev

    def archive_channel(self, channel: str) -> None:
        """Archive ``channel`` (reversible via ``conversations.unarchive``).

        The primary use is GC of a session's staging PC after a successful
        prod push; Slack has no channel-delete for standard workspaces, so
        archive is the strongest cleanup available.
        """
        self._request("conversations.archive", {"channel": channel})

    def _delete_thread(self, thread_ts: str, pace: float, jitter: float) -> None:
        """Delete an entire thread — replies bottom-up, OP last.

        Foreign replies (non-editable) will fail chat.delete; we skip them via
        ``editable`` filter. That leaves them orphaned if any exist, but in a
        single-member staging PC that shouldn't happen in practice.
        """
        replies = self.list_messages(thread_ts)
        # replies[0] is the OP itself; skip and delete OP last.
        for msg in reversed(replies[1:]):
            if not msg.editable:
                continue
            self._request("chat.delete", {"channel": self.channel, "ts": msg.id})
            if pace > 0:
                time.sleep(pace + random.uniform(0, jitter))
        # OP:
        self._request("chat.delete", {"channel": self.channel, "ts": thread_ts})

    def _thrds_metadata(
        self,
        state: SessionState,
        thread_slug: str | None,
        kind: str,
    ) -> dict:
        """Build the Slack metadata payload for one thrds-owned message.

        Emitted on every post/edit so ``recover`` can rebuild state from
        ``conversations.history`` by filtering on ``event_type == 'thrds'``
        and ``event_payload.session_id == <id>``.
        """
        payload = {
            "session_id": state.session_id,
            "doc_slug": state.doc_slug,
            "kind": kind,
        }
        if thread_slug is not None:
            payload["thread_slug"] = thread_slug
        return {
            "event_type": THRDS_METADATA_EVENT_TYPE,
            "event_payload": payload,
        }

    def _sync_doc_thread(
        self,
        thread: DocThread,
        existing_ts: str | None,
        state: SessionState,
        dry_run: bool,
        pace: float,
        jitter: float,
        suppress_unfurls: bool,
        frontmatter: Frontmatter | None = None,
    ) -> tuple[str, SyncResult]:
        """Sync one owned thread (its OP + replies) via `sync()`.

        Filters ``thread.messages`` to ours-only (``author is None``) before
        translating to a `Thread` — foreign messages are preserved on Slack
        by `core.sync`'s editable filter, never re-posted. ``frontmatter``
        carries the per-thread sender profiles (`op_sender` / ``sender.*``), so
        a `+++ as <name>` reply resolves to a `Msg` with that name/avatar (a
        sender-free thread yields the same bare-string `Thread` as before).
        Returns ``(op_ts, sync_result)``.
        """
        ours, wanted = strip_reactions([m for m in thread.messages if m.author is None])
        if self._controls and wanted and wanted[0] is not None:
            # A staged OP's 🟢 / 🔴 are `slck watch`'s (`_staging_controls`); a promote still adds them.
            wanted[0] = tuple(n for n in wanted[0] if not is_mark(n))
        if not ours:
            raise ValueError(
                f"Thread {thread.slug!r}: no ours messages to sync — every "
                "message has an author, which shouldn't be possible (OP must "
                "be ours). Data-model bug."
            )
        fm = frontmatter if frontmatter is not None else Frontmatter()
        core_thread = Thread(messages=resolve_messages(ours, fm))
        metadata: dict[str, dict] = {}
        for i, m in enumerate(ours):
            kind = "op" if i == 0 else "reply"
            metadata[m.content] = self._thrds_metadata(state, thread.slug, kind)
        result = self.sync(
            core_thread,
            thread_ts=existing_ts,
            dry_run=dry_run,
            pace=pace,
            jitter=jitter,
            suppress_unfurls=suppress_unfurls,
            metadata=metadata,
            reactions=wanted,
        )
        return result.thread_id, result

    def _sync_preamble(
        self,
        preamble: str | None,
        existing_ts: str | None,
        state: SessionState,
        dry_run: bool,
        pace: float,
        jitter: float,
        suppress_unfurls: bool,
        delete_on_absent: bool,
    ) -> str | None:
        """Sync the doc's preamble (a top-level message with no replies).

        - preamble absent + no existing_ts → nop, return None.
        - preamble absent + existing_ts + delete_on_absent → delete, return None.
          (Staging terraforms; prod leaves the existing preamble in place.)
        - preamble present + no existing_ts → post fresh, return new ts.
        - preamble present + existing_ts → edit in place, return existing_ts.
        """
        if preamble is None:
            if existing_ts is not None and delete_on_absent and not dry_run:
                self._request("chat.delete", {"channel": self.channel, "ts": existing_ts})
                return None
            return existing_ts  # preserved as-is (or None if never set)
        # Treat the preamble as a one-message "thread" (no replies).
        core_thread = Thread(messages=[preamble])
        metadata = {preamble: self._thrds_metadata(state, thread_slug=None, kind="preamble")}
        result = self.sync(
            core_thread,
            thread_ts=existing_ts,
            dry_run=dry_run,
            pace=pace,
            jitter=jitter,
            suppress_unfurls=suppress_unfurls,
            metadata=metadata,
        )
        return result.thread_id if not dry_run else (existing_ts or "<new>")

    def sync_doc_staging(
        self,
        doc: Doc,
        state: SessionState,
        dry_run: bool = False,
        pace: float = 0.4,
        jitter: float = 0.0,
        suppress_unfurls: bool = True,
    ) -> DocSyncResult:
        """Terraform-sync a `Doc` into its per-session staging PC.

        Creates the PC lazily on the first non-dry-run call (updates
        ``state.staging_channel`` and persists state immediately so a mid-run
        failure doesn't leak the channel handle). Terraform semantics:

        - Slugged threads present in state but absent from the doc are deleted.
        - Slugged threads in the doc are synced in place (`core.sync` reconciles
          OP + replies, preserving foreign messages via the editable filter).
        - Preamble is treated as a one-message thread; deletion on removal.

        Every thread must have a slug (state is slug-keyed). Bare ``===``
        threads raise ``ValueError``.
        """
        for t in doc.threads:
            if t.slug is None:
                raise ValueError(
                    "sync_doc_staging requires every thread to have a slug; "
                    "bare `===` threads aren't state-trackable."
                )

        # 0. Validate cross-refs + build phase-2 doc (placeholder-substituted
        #    if refs present + not dry-run; raw otherwise).
        phase2_doc = self._prepare_doc_for_refs(doc, dry_run)

        # 1. Ensure staging PC exists.
        if state.staging_channel is None and not dry_run:
            state.staging_channel = self.create_private_channel(state.staging_channel_name())
            state.save()  # persist eagerly — a mid-run failure shouldn't leak the channel handle
        channel = state.staging_channel if state.staging_channel is not None else "<new-pc>"

        prev_channel = self.channel
        self.channel = channel
        try:
            # 2. Preamble.
            preamble_ts = self._sync_preamble(
                phase2_doc.preamble,
                state.staging_preamble_ts,
                state,
                dry_run=dry_run,
                pace=pace,
                jitter=jitter,
                suppress_unfurls=suppress_unfurls,
                delete_on_absent=True,
            )
            if not dry_run:
                state.staging_preamble_ts = preamble_ts

            # 3. Delete stale slugs (in state, absent from doc).
            desired_slugs = {t.slug for t in phase2_doc.threads}
            stale_slugs = [s for s in list(state.staging_threads) if s not in desired_slugs]
            for slug in stale_slugs:
                thread_ts = state.staging_threads[slug]
                if not dry_run:
                    del state.staging_threads[slug]
                    self._delete_thread(thread_ts, pace=pace, jitter=jitter)

            # 4. Sync each desired thread.
            thread_ts_by_slug: dict[str, str] = {}
            thread_results: dict[str, SyncResult] = {}
            for thread in phase2_doc.threads:
                existing_ts = state.staging_threads.get(thread.slug)
                op_ts, sync_result = self._sync_doc_thread(
                    thread,
                    existing_ts,
                    state,
                    dry_run=dry_run,
                    pace=pace,
                    jitter=jitter,
                    suppress_unfurls=suppress_unfurls,
                )
                if not dry_run:
                    state.staging_threads[thread.slug] = op_ts
                thread_ts_by_slug[thread.slug] = op_ts
                thread_results[thread.slug] = sync_result

            # 5. Phase-3 ref resolution: fetch permalinks, rewrite ref-containing
            #    messages in place. Skipped on dry-run (no ts's to link to).
            if not dry_run:
                self._resolve_and_edit_refs(
                    doc,
                    channel,
                    preamble_ts,
                    thread_ts_by_slug,
                    state,
                    pace=pace,
                    jitter=jitter,
                    suppress_unfurls=suppress_unfurls,
                )
                state.save()

            return DocSyncResult(
                channel=channel,
                preamble_ts=preamble_ts,
                thread_ts_by_slug=thread_ts_by_slug,
                thread_results=thread_results,
                deleted_slugs=stale_slugs,
            )
        finally:
            self.channel = prev_channel

    @staticmethod
    def _chrome_line(
        state: SessionState,
        slug: str,
        filename: str,
        target_url: str | None = None,
        chrome: StagingChrome | None = None,
    ) -> str | None:
        """One staged thread's footer line, or None if there's nothing to say.

        Three affordances, all derived from state rather than content: where
        the draft is bound, the message it became once posted, and a deep link
        to its file in the gist. See `thrds.chrome` for the shape and why it
        lives in the text rather than in blocks. ``chrome`` is the remote's
        resolved config (defaults to the default staging remote's).
        """
        if chrome is None:
            chrome = remotes.resolve(state)[STAGING].chrome
        if chrome is None:
            return None
        entry = state.threads.get(slug)
        target = state.target_for(slug) if chrome.target_link else None
        posted = entry.posted_url if (
            chrome.posted_link and entry is not None
        ) else None
        return render_chrome(
            channel=target.channel if target is not None else None,
            thread_ts=target.thread_ts if target is not None else None,
            target_url=target_url,
            posted_url=posted,
            gist_id=state.gist_id if chrome.gist_link else None,
            filename=filename,
            channel_name=(
                state.channel_names.get(target.channel) if target is not None else None
            ),
        )

    def _live_chrome(self, op_ts: str) -> tuple[str | None, bool]:
        """``(chrome line, is_finalized)`` for the staged message at ``op_ts``.

        Both halves matter to the reconcile. The line can be identical while
        the *shape* changes — dropping a thread finalizes it without altering a
        word of its chrome — so comparing text alone would leave it unlocked
        forever.

        Entity-decoded, because Slack HTML-encodes ``&`` on storage: a
        permalink's ``&cid=`` comes back ``&amp;cid=``, and comparing that
        against freshly-rendered chrome would report drift on every push and
        re-edit every message forever. Glyphs are normalized for the same
        reason — see :data:`thrds.chrome.GLYPH_ALIASES`.
        """
        result = self._request("conversations.replies", {
            "channel": self.channel,
            "ts": op_ts,
            "limit": 1,
        })
        message = (result.get("messages") or [{}])[0]
        contexts = [
            b for b in (message.get("blocks") or []) if b.get("type") == "context"
        ]
        if contexts:
            line = normalize_glyphs(_decode_entities("".join(
                e.get("text", "") for e in contexts[0].get("elements", [])
                if e.get("type") == "mrkdwn"
            )))
            return (line or None), True
        text = normalize_glyphs(_decode_entities(message.get("text", "")))
        lines = text.rstrip("\n").split("\n")
        if len(lines) < 2:
            return None, False
        last = lines[-1].strip()
        return (last, False) if parse_chrome(last) is not None else (None, False)

    def _live_chrome_line(self, op_ts: str) -> str | None:
        """Just the chrome line — what `pull_chrome_edits` reads."""
        return self._live_chrome(op_ts)[0]

    def _reconcile_chrome(
        self,
        op_ts: str,
        content: str,
        pace: float,
        jitter: float,
    ) -> bool:
        """Bring the staged message at ``op_ts`` in line with its desired chrome.

        Body reconciliation can't cover this: `core.sync` compares *content*,
        and the footer isn't part of content — it's derived from `thrds.yml`.
        An OP whose text is unchanged is SKIPped, so a thread promoted since
        the last push would never gain its `posted` link. Chrome that only
        lands when the body happens to change is chrome you can't trust to
        reflect state, so a push converges it explicitly.

        Returns whether an edit was issued.
        """
        footer = (self._chrome_by_content or {}).get(content)
        if not footer:
            return False
        want = (footer, content in self._finalized_content)
        if self._live_chrome(op_ts) == want:
            return False
        if pace > 0:
            time.sleep(pace + random.uniform(0, jitter))
        self.edit(op_ts, content)
        return True

    def restage_chrome(self, state: SessionState, slug: str, filename: str) -> bool:
        """Re-render the chrome line on ``slug``'s staged OP from ``state``, keeping the body Slack has.

        For a target changed outside a push (`slck retarget`, ``@thrds retarget``): `pull` reads a draft's chrome
        line back as its target, so a line still naming the old one would undo the change. The body is re-sent as
        read back, not from the file, which may hold edits not pushed yet. Returns whether an edit was issued.
        """
        remote = remotes.resolve(state)[STAGING]
        entry = state.threads.get(slug)
        p = entry.remotes.get(remote.name) if entry is not None else None
        op_ts = p.ts if p is not None else None
        if op_ts is None or remote.channel is None:
            return False
        prev_channel, self.channel = self.channel, remote.channel
        try:
            result = self._request("conversations.replies", {"channel": self.channel, "ts": op_ts, "limit": 1})
            content = self._message_markdown((result.get("messages") or [{}])[0], self.table_wrap)
            line = self._chrome_for_threads([DocThread(slug=slug, messages=[DocMessage(content)])], state, {slug: filename}, remote.chrome).get(slug)
            if line is None:
                return False
            self._chrome_by_content = {content: line}
            return self._reconcile_chrome(op_ts, content, pace=0.0, jitter=0.0)
        finally:
            self.channel = prev_channel
            self._chrome_by_content = None

    def _target_urls(self, state: SessionState, slugs: list[str]) -> dict[str, str]:
        """slug → permalink of the message each reply-targeted thread answers.

        Only threads bound *into* a thread need one; the footer renders those
        as a linked arrow rather than a raw ts. Failures are swallowed: a
        stale target shouldn't fail a staging push, it should just render the
        plainer channel-only form.
        """
        urls: dict[str, str] = {}
        for slug in slugs:
            target = state.target_for(slug)
            if target is None or target.thread_ts is None:
                continue
            try:
                urls[slug] = self.permalink(target.thread_ts, channel=target.channel)
            except Exception:  # noqa: BLE001 — best-effort affordance
                continue
        return urls

    def _resolve_channel_names(self, state: SessionState, slugs: list[str]) -> None:
        """Cache ``channel id → name`` for each thread's target.

        A posted thread's condensed footer names the channel in link text (a
        draft's ``<#C…>`` mention lets Slack do the naming), and the version
        viewer labels every thread's target with it, offline. One
        `conversations.info` per channel — versus paginating
        `conversations.list` over the whole workspace for a display string —
        and it persists in `thrds.yml`, so a session pays at most once.

        Failures are swallowed like `_target_urls`': a name we can't resolve
        means the footer renders its longer form and the viewer shows the id,
        not that the push fails.
        """
        for slug in slugs:
            target = state.target_for(slug)
            if target is None or target.channel in state.channel_names:
                continue
            try:
                r = self._request('conversations.info', {'channel': target.channel})
            except Exception:  # noqa: BLE001 — best-effort affordance
                continue
            if name := (r.get('channel') or {}).get('name'):
                state.channel_names[target.channel] = name

    def _chrome_for_threads(
        self,
        threads: list[DocThread],
        state: SessionState,
        filenames: dict[str, str],
        chrome: StagingChrome | None,
    ) -> dict[str, str]:
        """Map each thread's slug → its footer line (per the remote's chrome)."""
        if chrome is None or not chrome.any_enabled:
            return {}
        slugs = [t.slug for t in threads]
        target_urls = self._target_urls(state, slugs)
        by_slug: dict[str, str] = {}
        for thread in threads:
            line = self._chrome_line(
                state,
                thread.slug,
                filenames.get(thread.slug, f'{thread.slug}.md'),
                target_urls.get(thread.slug),
                chrome=chrome,
            )
            if line:
                by_slug[thread.slug] = line
        return by_slug

    def _register_chrome(self, threads: list[DocThread]) -> None:
        """Bind these threads' OP *contents* to their slugs' chrome.

        `post`/`edit` see only content, so the footer has to be reachable by it —
        but one OP passes through up to three contents in a single push: the
        authored text, the placeholder-URL text used to size cross-refs, and
        the real-permalink text of phase 3. All three are the same thread, so
        all three register the same blocks. Without this an OP containing a
        cross-ref would lose its chrome the instant refs resolved, which is
        exactly the OP most worth annotating.

        Replies never register: only ``ours[0]`` is bound.
        """
        if not self._chrome_by_slug:
            return
        if self._chrome_by_content is None:
            self._chrome_by_content = {}
        for thread in threads:
            line = self._chrome_by_slug.get(thread.slug)
            if line is None:
                continue
            ours, _ = strip_reactions([m for m in thread.messages if m.author is None])
            if ours and thread.slug in self._finalized_slugs:
                self._finalized_content.add(ours[0].content)
            if ours:
                self._chrome_by_content[ours[0].content] = line

    def sync_threads_staging(
        self,
        threads: list[DocThread],
        state: SessionState,
        dry_run: bool = False,
        pace: float = 0.4,
        jitter: float = 0.0,
        suppress_unfurls: bool = True,
        filenames: dict[str, str] | None = None,
        remote: Remote | None = None,
        frontmatter_by_slug: dict[str, Frontmatter] | None = None,
    ) -> DocSyncResult:
        """Terraform-sync a session's thread files into its staging PC.

        The per-thread-model counterpart to :meth:`sync_doc_staging`. Same
        terraform semantics — threads recorded in state but no longer on disk
        are deleted from Slack, threads on disk are reconciled in place — but
        driven by ``NN-slug.md`` files rather than one doc's ``===`` sections,
        and with no preamble special case (a preamble is just ``00-preamble``,
        an ordinary thread).

        Cross-references still resolve across the whole session: the threads
        are assembled into a transient `Doc` purely so the existing two-phase
        ref machinery (placeholder → real permalink) can operate over all of
        them at once, since a ``[text](#slug)`` link points from one file to
        another.
        """
        for t in threads:
            if t.slug is None:
                raise ValueError(
                    "sync_threads_staging requires every thread to have a slug; "
                    "a thread's slug is its filename."
                )

        if remote is None:
            remote = remotes.resolve(state)[STAGING]

        doc = Doc(threads=threads)
        phase2_doc = self._prepare_doc_for_refs(doc, dry_run)

        if remote.channel is None and not dry_run:
            # Only the default staging remote is provisionable (an extra
            # staging-role remote must declare its channel at config time).
            state.staging_channel = self.create_private_channel(state.staging_channel_name())
            state.save()  # persist eagerly — a mid-run failure shouldn't leak the channel handle
            remote = remotes.resolve(state)[remote.name]
        channel = remote.channel if remote.channel is not None else "<new-pc>"

        prev_channel = self.channel
        self.channel = channel
        # `_staging_controls`, spanning the `try` below.
        prev_controls = self._controls, self._command_bot
        self._controls, self._command_bot = True, state.bot_user
        self._resolve_channel_names(state, [t.slug for t in phase2_doc.threads])
        self.resolve_user_names(state, [m.content for t in phase2_doc.threads for m in t.messages])
        # Chrome is staging-only by construction: it's attached here and
        # nowhere in `promote_thread`, so a prod post can't carry it.
        self._chrome_by_slug = self._chrome_for_threads(
            phase2_doc.threads, state, filenames or {}, remote.chrome,
        )
        # A terminal thread's staged copy finalizes: chrome moves into blocks,
        # which Slack renders more quietly and — the point — makes uneditable.
        # `reopen` is the way back.
        self._finalized_slugs = {
            slug for slug, e in state.threads.items()
            if e.is_terminal and remote.chrome is not None
            and remote.chrome.finalize_terminal
        }
        self._register_chrome(doc.threads)
        self._register_chrome(phase2_doc.threads)
        try:
            # Threads recorded in state but no longer on disk: terraform away.
            # Only those with a staging message to delete are considered — an
            # entry that never reached staging has nothing to clean up.
            desired = {t.slug for t in phase2_doc.threads}

            def root_at(e: ThreadEntry) -> str | None:
                p = e.remotes.get(remote.name)
                return p.ts if p is not None else None

            stale = [
                slug for slug, e in sorted(state.threads.items())
                if slug not in desired and root_at(e) is not None
            ]
            for slug in stale:
                if not dry_run:
                    self._delete_thread(root_at(state.threads[slug]), pace=pace, jitter=jitter)
                    del state.threads[slug]

            thread_ts_by_slug: dict[str, str] = {}
            thread_results: dict[str, SyncResult] = {}
            fm_by_slug = frontmatter_by_slug or {}
            for thread in phase2_doc.threads:
                entry = state.thread(thread.slug)
                op_ts, sync_result = self._sync_doc_thread(
                    thread,
                    root_at(entry),
                    state,
                    dry_run=dry_run,
                    pace=pace,
                    jitter=jitter,
                    suppress_unfurls=suppress_unfurls,
                    frontmatter=fm_by_slug.get(thread.slug),
                )
                if not dry_run:
                    entry.pointer(remote.name).ts = op_ts
                    # Every message's ts, in order, as prod keeps them: the version viewer pairs messages by them.
                    entry.pointer(remote.name).msg_ts = list(sync_result.message_ids) or None
                    # The OP's body may have been SKIPped (unchanged) while its
                    # chrome drifted — e.g. the thread got promoted since the
                    # last push, so a `✓ posted` link is now due.
                    ours, _ = strip_reactions([m for m in thread.messages if m.author is None])
                    if ours:
                        self._reconcile_chrome(op_ts, ours[0].content, pace, jitter)
                thread_ts_by_slug[thread.slug] = op_ts
                thread_results[thread.slug] = sync_result

            if not dry_run:
                self._resolve_and_edit_refs(
                    doc,
                    channel,
                    None,
                    thread_ts_by_slug,
                    state,
                    pace=pace,
                    jitter=jitter,
                    suppress_unfurls=suppress_unfurls,
                    frontmatter_by_slug=fm_by_slug,
                )
                state.save()

            return DocSyncResult(
                channel=channel,
                preamble_ts=None,
                thread_ts_by_slug=thread_ts_by_slug,
                thread_results=thread_results,
                deleted_slugs=stale,
            )
        finally:
            self.channel = prev_channel
            self._controls, self._command_bot = prev_controls
            self._chrome_by_content = None
            self._chrome_by_slug = None
            self._finalized_content = set()
            self._finalized_slugs = set()

    def promote_thread(
        self,
        slug: str,
        thread: DocThread,
        target: ThreadTarget,
        state: SessionState,
        dry_run: bool = False,
        pace: float = 0.4,
        jitter: float = 0.0,
        suppress_unfurls: bool = True,
        frontmatter: Frontmatter | None = None,
        keep_old: bool = False,
    ) -> SyncResult:
        """Post one thread to its own target. Never touches any other thread.

        The per-thread replacement for ``sync_doc_prod``'s whole-doc push (see
        ``specs/done/per-thread-model.md``). Two shapes, decided by the target:

        - ``target.thread_ts is None`` → the thread's messages become a new
          top-level message plus its replies. A re-promote reconciles only
          the messages recorded in ``entry.posted_msg_ts``: a reply typed by
          hand with our token's identity is preserved like a foreign one.
        - ``target.thread_ts`` set → the messages go *into* that existing
          thread as replies, and the reconcile is scoped to the messages
          THIS SLUG previously posted there (``entry.posted_msg_ts``). Every
          other message is preserved in place — foreign users' via
          ``editable=False``, and, critically, our own token's messages from
          other slugs or manual posts via ``only_ts``. A first promote has an
          empty scope and is therefore strictly append-only. (Converging the
          whole thread here once edited/deleted three unrelated posts — see
          ``specs/done/promote-shared-thread-safety.md``.)

        When the thread's posted messages aren't at ``target`` (it was
        retargeted after posting), it *moves*: nothing of ours is at the target
        yet, so the post there is append-only, like a first promote, and the
        old copy is recorded as superseded, for `delete_old` to delete (or,
        ``keep_old``, as kept). See `plan_move` and
        ``specs/done/move-posted-thread.md``.

        Deliberately does **not** archive the staging channel: other threads in
        the session are still live drafts. Archiving is its own verb, gated on
        every thread reaching a terminal state.
        """
        ours, wanted = strip_reactions([m for m in thread.messages if m.author is None])
        if not ours:
            raise ValueError(
                f"Thread {slug!r}: no messages of ours to post."
            )
        # Fail closed. Chrome is stripped on pull, but "stripped on pull" is a
        # step that can fail open; publishing a secret-gist URL to a real
        # channel is the one failure worth an assertion at the boundary.
        leaked = [i for i, m in enumerate(ours) if has_chrome(m.content)]
        if leaked:
            raise ValueError(
                f"Thread {slug!r}: message(s) at index {leaked} still carry a staging "
                f"chrome footer; refusing to post. Re-pull the thread (or delete the "
                f"trailing footer line) before promoting."
            )

        entry = state.thread(slug)
        was = entry.posted_place
        moving = was is not None and was != target
        only_ts: set[str] | None
        if moving:
            # Our messages are elsewhere: none at the target to reconcile.
            only_ts = set()
        elif target.thread_ts is not None:
            # Shared thread: reconcile only what this slug posted before.
            # Legacy entries predate `posted_msg_ts`; their `posted_ts` is
            # trustworthy unless it recorded the thread root (an old bug),
            # which is someone else's message and must stay out of scope.
            if entry.posted_msg_ts is not None:
                only_ts = set(entry.posted_msg_ts)
            elif entry.posted_ts and entry.posted_ts != target.thread_ts:
                only_ts = {entry.posted_ts}
            else:
                only_ts = set()
        elif entry.posted_msg_ts is not None:
            # Our own thread, promoted before: the same whitelist. A reply
            # typed by hand in the Slack UI with our token's identity is as
            # editable as promote's posts; only the record tells them apart.
            # The root is ours by construction (`posted_ts`).
            only_ts = set(entry.posted_msg_ts) | ({entry.posted_ts} if entry.posted_ts else set())
        else:
            # A new thread (nothing to reconcile), or a legacy entry that
            # predates `posted_msg_ts`: every editable message counts as this
            # slug's, and the CLI's plan warns before any EDIT / DELETE.
            only_ts = None

        prev_channel = self.channel
        self.channel = target.channel
        try:
            fm = frontmatter if frontmatter is not None else Frontmatter()
            core_thread = Thread(messages=resolve_messages(ours, fm))
            metadata = {
                m.content: self._thrds_metadata(state, slug, "op" if i == 0 else "reply")
                for i, m in enumerate(ours)
            }
            result = self.sync(
                core_thread,
                thread_ts=target.thread_ts if moving else target.thread_ts or entry.posted_ts,
                dry_run=dry_run,
                pace=pace,
                jitter=jitter,
                suppress_unfurls=suppress_unfurls,
                metadata=metadata,
                only_ts=only_ts,
                reactions=wanted,
            )
            if not dry_run:
                # Record OUR messages: `posted_ts` is the first of ours (the
                # thread root only when the thread is ours), and the full list
                # is the whitelist for the next re-promote.
                old = list(entry.posted_msg_ts or [entry.posted_ts]) if moving else []
                first_ours = result.message_ids[0] if result.message_ids else result.thread_id
                entry.record_posted(target, first_ours, list(result.message_ids), self.permalink(first_ours))
                if moving:
                    entry.supersede(was.channel, old, kept=keep_old)
                entry.state = 'posted'
            return result
        finally:
            self.channel = prev_channel

    def plan_move(self, slug: str, state: SessionState, target: ThreadTarget, keep_old: bool = False) -> MovePlan | None:
        """What promoting ``slug`` to ``target`` deletes after posting, read from Slack now; None if nothing.

        Its old copy, when its posted messages aren't at ``target``, and what an earlier move left behind and didn't
        keep (`RemotePointer.superseded`). Each message is read where it is: its text, whether this token wrote it,
        others' reactions on it, and, for a root, replies under it that wouldn't be deleted with it."""
        entry = state.threads.get(slug)
        p = entry.remotes.get(PROD_REMOTE) if entry is not None else None
        if p is None:
            return None
        was = p.place
        moving = was is not None and was != target
        olds = [(was.channel, ts, i) for i, ts in enumerate(p.msg_ts or [p.ts])] if moving else []
        olds += [(s.channel, s.ts, None) for s in p.superseded or () if not s.kept]
        if not olds:
            return None
        deleting = {(channel, ts) for channel, ts, _ in olds}
        found = []
        for channel, ts, i in olds:
            msgs = self._messages_at(channel, ts)
            own = msgs[0] if msgs and msgs[0].id == ts else None
            if own is None:
                found.append(OldMessage(channel=channel, ts=ts, index=i, text=None))
                continue
            found.append(OldMessage(
                channel=channel, ts=ts, index=i, text=own.content, ours=own.editable,
                reactions=self.others_reactions(ts) or None,
                orphans=sum((channel, m.id) not in deleting for m in msgs[1:]),
            ))
        return MovePlan(slug=slug, frm=was if moving else None, to=target, old=found[::-1], keep=keep_old)

    def _messages_at(self, channel: str, ts: str) -> list[Message]:
        """Message ``ts`` in ``channel`` and, when it's a root, its replies (``[]`` if it's gone): `conversations.replies`
        on a reply's ts returns just that reply."""
        prev, self.channel = self.channel, channel
        try:
            return self.list_messages(ts)
        except SlackApiError as e:
            if e.code not in ('thread_not_found', 'message_not_found'):
                raise
            return []
        finally:
            self.channel = prev

    def delete_old(self, slug: str, state: SessionState, orphans_ok: bool = False) -> tuple[list[str], list[str]]:
        """Delete what a move left of ``slug``'s old copy (`RemotePointer.superseded`, the kept ones aside), last
        first, so a root goes after its replies. Each one deleted, or found already gone, leaves the record; one Slack
        refuses stays in it, for the next `promote` (or `slck rm`). Returns the ts deleted, and why each failure
        failed."""
        p = state.thread(slug).pointer(PROD_REMOTE)
        deleted, failed, left = [], [], []
        for s in reversed(p.superseded or []):
            if s.kept:
                left.append(s)
                continue
            prev, self.channel = self.channel, s.channel
            try:
                self.delete(s.ts, orphans_ok=orphans_ok)
                deleted.append(s.ts)
            except SlackApiError as e:
                if e.code != 'message_not_found':
                    failed.append(f'{s.channel} {s.ts}: {e.code}')
                    left.append(s)
            except OrphanedRepliesError as e:
                failed.append(f'{s.channel} {s.ts}: {e.reply_count} replies would be orphaned')
                left.append(s)
            finally:
                self.channel = prev
        p.superseded = left[::-1] or None
        return deleted, failed

    def sync_doc_prod(
        self,
        doc: Doc,
        state: SessionState,
        channel: str | None = None,
        keep_staging: bool = False,
        dry_run: bool = False,
        pace: float = 0.4,
        jitter: float = 0.0,
        suppress_unfurls: bool = True,
    ) -> DocSyncResult:
        """Additive sync of a `Doc` into its real target channel.

        Additive semantics (opposite of ``sync_doc_staging``): threads absent
        from the doc are LEFT in place on Slack (never terraform-deleted); the
        preamble on a channel is edited if the doc still has one but preserved
        otherwise. Owned threads present in state are reconciled by
        ``core.sync``; new threads in the doc get posted fresh and recorded in
        ``state.prod_threads[channel]``.

        ``channel`` overrides ``state.prod_channel`` for this call; the first
        successful (non-dry-run) call pins the resolved channel into
        ``state.prod_channel`` for subsequent runs.

        On success (non-dry-run), archives the session's staging PC unless
        ``keep_staging=True`` — the "prod push finalizes the session" GC step.
        The state records (``staging_channel`` + ``staging_threads``) are
        preserved as history; ``conversations.unarchive`` reopens the PC if
        needed.
        """
        for t in doc.threads:
            if t.slug is None:
                raise ValueError(
                    "sync_doc_prod requires every thread to have a slug; "
                    "bare `===` threads aren't state-trackable."
                )

        target = channel if channel is not None else state.prod_channel
        if target is None:
            raise ValueError(
                "No prod channel — pass channel= or set state.prod_channel first."
            )

        # 0. Validate cross-refs + build phase-2 doc.
        phase2_doc = self._prepare_doc_for_refs(doc, dry_run)

        prev_channel = self.channel
        self.channel = target
        try:
            # 1. Preamble (additive: preserved on absence).
            preamble_ts = self._sync_preamble(
                phase2_doc.preamble,
                state.prod_preamble_ts.get(target),
                state,
                dry_run=dry_run,
                pace=pace,
                jitter=jitter,
                suppress_unfurls=suppress_unfurls,
                delete_on_absent=False,
            )
            if not dry_run:
                if preamble_ts is not None:
                    state.prod_preamble_ts[target] = preamble_ts
                # If preamble_ts is None here (no doc preamble, no prior state), leave state clean.

            # 2. Threads: sync-in-place, add-if-new. No delete of state entries absent from doc.
            thread_ts_by_slug: dict[str, str] = {}
            thread_results: dict[str, SyncResult] = {}
            for thread in phase2_doc.threads:
                existing_ts = state.get_thread_ts(target, thread.slug)
                op_ts, sync_result = self._sync_doc_thread(
                    thread,
                    existing_ts,
                    state,
                    dry_run=dry_run,
                    pace=pace,
                    jitter=jitter,
                    suppress_unfurls=suppress_unfurls,
                )
                if not dry_run:
                    state.set_thread_ts(target, thread.slug, op_ts)
                thread_ts_by_slug[thread.slug] = op_ts
                thread_results[thread.slug] = sync_result

            # 3. Phase-3 ref resolution.
            if not dry_run:
                self._resolve_and_edit_refs(
                    doc,
                    target,
                    preamble_ts,
                    thread_ts_by_slug,
                    state,
                    pace=pace,
                    jitter=jitter,
                    suppress_unfurls=suppress_unfurls,
                )
                state.prod_channel = target  # pin for future runs
                state.save()

            # 4. Auto-archive the staging PC unless the caller opted out. Staging thrds didn't create (a self-DM, an
            # adopted channel) is never archived.
            if not dry_run and not keep_staging and state.staging_channel is not None and state.staging_kind is None:
                self.archive_channel(state.staging_channel)

            return DocSyncResult(
                channel=target,
                preamble_ts=preamble_ts,
                thread_ts_by_slug=thread_ts_by_slug,
                thread_results=thread_results,
                deleted_slugs=[],
            )
        finally:
            self.channel = prev_channel

    # --- Doc-level pull ---
    def _user_info(self, user_id: str) -> dict:
        """``users.info``'s ``user`` record for ``user_id``, cached per client: a pull's authors and the session's
        mentions often name the same people, and each costs one call."""
        if user_id not in self._user_cache:
            self._user_cache[user_id] = self._request("users.info", {"user": user_id})["user"]
        return self._user_cache[user_id]

    def _resolve_user_name(self, user_id: str) -> str:
        """Look up ``user_id`` → username (Slack ``name`` field), cached per-client.

        Used to populate ``DocMessage.author`` on pull; the cache dedupes
        ``users.info`` calls when several messages share the same author.
        """
        return self._user_info(user_id)["name"]

    def resolve_user_names(self, state: SessionState, texts: Iterable[str]) -> None:
        """Cache ``user id → display name`` in ``state.user_names`` for each user ``texts`` mention (``<@U…>``) that
        it doesn't name yet, for the version viewer to draw ``@Alex Doe`` where Slack does. One ``users.info`` per
        new id, at most once per session, as `_resolve_channel_names` does for channels. Best-effort like it, too: a
        user we can't look up (deleted, or a token without ``users:read``) stays an id in the viewer, and the push
        or pull goes on."""
        for user_id in sorted({m.group(1) for t in texts for m in USER_MENTION_RE.finditer(t)} - state.user_names.keys()):
            try:
                user = self._user_info(user_id)
            except Exception:  # noqa: BLE001 — best-effort affordance
                continue
            if name := display_name(user):
                state.user_names[user_id] = name

    def _raw_to_doc_message(self, raw: dict) -> DocMessage:
        """Convert a raw Slack message dict → `DocMessage`.

        ``author=None`` for messages we authored (matched via ``bot_ids``);
        else the username resolved from ``users.info``.

        Runs ``to_markdown`` on the raw Slack text so pulled content is in the
        same format the local doc uses — the roundtrip diff is a real content
        diff rather than a format-mismatch diff. Body comes from
        :meth:`_message_markdown`, which prefers Slack's own parse tree.
        """
        user_id, bot_id = self.bot_ids
        ours = raw.get("user") == user_id or (bot_id is not None and raw.get("bot_id") == bot_id)
        content = self._message_markdown(raw, self.table_wrap)
        if ours:
            return DocMessage(content=join_reactions(content, self._own_reactions(raw) or None), author=None)
        return DocMessage(content=content, author=self._resolve_user_name(raw["user"]))

    def _pull_thread_docmessages(self, thread_ts: str) -> list[DocMessage]:
        """Fetch a thread's OP + replies from ``self.channel``, translate to DocMessages."""
        result = self._request("conversations.replies", {
            "channel": self.channel,
            "ts": thread_ts,
        })
        self._observe_reactions(result.get("messages", []))
        kept = [m for m in result.get("messages", []) if not is_command(m, self._command_bot)]
        out = [self._raw_to_doc_message(m) for m in kept]
        self.read_own_ts[thread_ts] = [m["ts"] for m, d in zip(kept, out) if d.author is None]
        return out

    def record_staging_msg_ts(self, state: SessionState) -> None:
        """Each staging thread this client read: its own messages' ts, in order, into its staging pointer's
        ``msg_ts`` (what `pull` and `adopt -s` read, as a push records what it wrote). The version viewer pairs a
        thread's messages by them, so a reply rewritten in Slack reads as an edit of that reply."""
        for entry in state.threads.values():
            p = entry.remotes.get(STAGING)
            if p is not None and p.ts is not None and p.ts in self.read_own_ts:
                p.msg_ts = list(self.read_own_ts[p.ts]) or None

    def _reverse_cross_refs(
        self,
        content: str,
        channel: str,
        thread_ts_by_slug: dict[str, str],
    ) -> str:
        """Rewrite `[text](permalink)` back to `[text](#slug)` for our own threads.

        The push path resolved `[text](#slug)` → `[text](<slack-permalink>)`;
        this reverses it so a `thrds slack pull --write` writes doc content the
        `push` codepath can consume again as source. Without this, `pull`
        would clobber every cross-ref with a permalink and a subsequent
        push would send the URL literally (bypassing ref resolution).

        Matches only permalinks in ``channel`` whose thread_ts is in our
        slug map — foreign links, links to other channels, and links to
        threads not tracked by this doc pass through unchanged.
        """
        if not thread_ts_by_slug:
            return content
        ts_to_slug = {ts: slug for slug, ts in thread_ts_by_slug.items()}
        # `(permalink)` where the URL matches our workspace + channel and
        # carries a `thread_ts=<ts>` we recognize.
        cid = re.escape(channel)
        # The `p<ts_no_dot>` fragment isn't reliable (Slack sometimes omits it
        # in shorter permalinks), but `thread_ts=<ts>` is always present on
        # thread-parent permalinks.
        pattern = re.compile(rf'\((https?://[^)]*/archives/{cid}/[^)]*thread_ts=([\d.]+)[^)]*)\)')

        def repl(m: re.Match) -> str:
            ts = m.group(2)
            slug = ts_to_slug.get(ts)
            return f'(#{slug})' if slug else m.group(0)

        return pattern.sub(repl, content)

    def _pull_doc(
        self,
        channel: str,
        preamble_ts: str | None,
        thread_ts_by_slug: dict[str, str],
        only: set[str] | None = None,
    ) -> Doc:
        """Fetch a doc's content from ``channel`` given the state pointers.

        Threads are returned in OP-ts numerical order (= channel post-order),
        which is stable regardless of how ``thread_ts_by_slug`` is iterated.

        Applies ``_reverse_cross_refs`` on each message's content so pulled
        text uses ``#slug`` refs (symmetric with local doc format).

        ``only`` restricts which threads are *fetched* without narrowing
        ``thread_ts_by_slug``, which stays whole: it's the map cross-refs
        resolve against, so filtering it would leave a link to an unfetched
        sibling as a raw permalink and report that as a change.
        """
        prev_channel = self.channel
        self.channel = channel
        try:
            preamble = None
            if preamble_ts is not None:
                msgs = self._pull_thread_docmessages(preamble_ts)
                if msgs:
                    # Preamble has no replies; the OP is the only message.
                    preamble = self._reverse_cross_refs(
                        msgs[0].content, channel, thread_ts_by_slug,
                    )

            sorted_slugs = sorted(thread_ts_by_slug, key=lambda s: float(thread_ts_by_slug[s]))
            threads = []
            for slug in sorted_slugs:
                if only is not None and slug not in only:
                    continue
                msgs = self._pull_thread_docmessages(thread_ts_by_slug[slug])
                threads.append(DocThread(
                    slug=slug,
                    messages=[
                        DocMessage(
                            content=self._reverse_cross_refs(m.content, channel, thread_ts_by_slug),
                            author=m.author,
                        )
                        for m in msgs
                    ],
                ))
            return Doc(preamble=preamble, threads=threads)
        finally:
            self.channel = prev_channel

    def scan_thrds_metadata(
        self,
        channel: str,
        oldest: float | None = None,
        latest: float | None = None,
        cursor: str | None = None,
        max_pages: int | None = None,
        on_page: 'callable | None' = None,
    ) -> dict[str, RecoveredSession]:
        """Scan ``channel``'s history for messages carrying thrds metadata.

        Backs the ``thrds slack recover`` verb: every ``chat.postMessage`` /
        ``chat.update`` this client makes stamps ``event_type='thrds'`` +
        ``event_payload={session_id, doc_slug, thread_slug, kind}`` on the
        message (see ``_thrds_metadata``). This method reverses that: it
        walks ``conversations.history`` (with ``include_all_metadata``) and
        groups matching messages by ``session_id`` into `RecoveredSession`s
        that carry enough info to rebuild `SessionState.{staging,prod}_*`.

        Only top-level messages contribute to the returned map because
        ``conversations.history`` returns thread parents only. `kind='op'`
        messages populate ``thread_ts_by_slug`` (slug → OP ts) and
        ``kind='preamble'`` messages set ``preamble_ts``. `kind='reply'`
        messages live under an OP and would only surface via
        ``conversations.replies`` — but they don't influence the map,
        so we don't fetch them.

        Metadata is only visible to the app that posted the message
        (Slack API contract), so ``recover`` only works with the same
        token/app that authored the original posts. Cross-token recovery
        would need a workspace-admin API and is out of scope.

        Raises `ValueError` on metadata-shape inconsistency (two messages
        with the same session_id disagreeing on ``doc_slug``) — treat that
        as corruption, don't silently pick a side.

        Args:
            oldest: unix timestamp lower bound; forwarded to Slack as
                ``oldest=<ts>``. Cheapest way to bound the scan when the
                user knows a rough post date.
            latest: unix timestamp upper bound; forwarded as ``latest=<ts>``.
                Symmetric with ``oldest`` — the pair defines a scan window.
                Time-anchored resume after a `ScanCapReached`: re-run with
                ``latest`` set to the exception's ``oldest_ts_reached``.
            cursor: Slack pagination token to start from. Set on the
                exception when ``max_pages`` fires; pass it back verbatim
                for an exact resume (no re-scan of covered pages).
            max_pages: safety cap on pages fetched. If reached before
                ``has_more`` clears, raise `ScanCapReached` carrying the
                next cursor + min ts reached — the caller decides whether
                to widen the cap, narrow the window, or resume. Metadata is
                not indexable (no `has_metadata:` search operator), so this
                is the only backstop against runaway scans on busy channels.
            on_page: called with ``(page_num, msg_count)`` after each page
                fetch — for progress-log hooks. `page_num` is 1-based.
        """
        # session_id -> mutable working dict; assembled into RecoveredSession at the end
        partial: dict[str, dict] = {}
        page_cursor: str | None = cursor
        page_num = 0
        # Track the min ts we've observed across all messages (not just
        # thrds-tagged ones) so `ScanCapReached` can report where we stopped.
        min_ts_seen: str | None = None
        while True:
            page_num += 1
            if max_pages is not None and page_num > max_pages:
                # Report the cursor we WOULD have used next, so a resume
                # re-issues the same next request.
                raise ScanCapReached(
                    f'scan_thrds_metadata: hit --max-pages={max_pages} on channel '
                    f'{channel}; scanned ~{max_pages * 200} messages without exhausting history. '
                    f'Reached back to ts={min_ts_seen}. '
                    'Options: widen with `--max-pages N`, narrow with `--oldest-days N`, '
                    'or resume via `--cursor <token>` (see stderr for the token).',
                    next_cursor=page_cursor,
                    oldest_ts_reached=min_ts_seen,
                    pages_scanned=page_num - 1,
                )
            params: dict = {
                'channel': channel,
                'limit': 200,
                'include_all_metadata': True,
            }
            # Slack requires ts bounds as *strings* with >=7 decimal places
            # — a JSON float, or a string with fewer decimals, silently
            # returns the wrong result set (empirically: `latest` as float
            # → 0 msgs; `.6f` → 0 msgs; `.7f` → correct). No idea whether
            # this is documented or a length-based string-comparison
            # peculiarity of their server; `.9f` sits comfortably above
            # the cutoff and matches nanosecond precision.
            if oldest is not None:
                params['oldest'] = f'{oldest:.9f}'
            if latest is not None:
                params['latest'] = f'{latest:.9f}'
            if page_cursor:
                params['cursor'] = page_cursor
            result = self._request('conversations.history', params)
            msgs = result.get('messages', [])
            if on_page is not None:
                on_page(page_num, len(msgs))
            # Track the min ts across ALL messages (thrds-tagged or not) —
            # that's the "how far back did we get" datum for a resume prompt.
            for msg in msgs:
                ts = msg.get('ts')
                if ts and (min_ts_seen is None or float(ts) < float(min_ts_seen)):
                    min_ts_seen = ts
            for msg in msgs:
                md = msg.get('metadata') or {}
                if md.get('event_type') != THRDS_METADATA_EVENT_TYPE:
                    continue
                payload = md.get('event_payload') or {}
                session_id = payload.get('session_id')
                doc_slug = payload.get('doc_slug')
                kind = payload.get('kind')
                if not (session_id and doc_slug and kind):
                    # Malformed thrds metadata — skip rather than crash the whole scan.
                    continue
                ts = msg['ts']
                sess = partial.setdefault(session_id, {
                    'doc_slug': doc_slug,
                    'preamble_ts': None,
                    'threads': {},
                    'oldest_ts': ts,
                    'newest_ts': ts,
                })
                if sess['doc_slug'] != doc_slug:
                    raise ValueError(
                        f'Inconsistent doc_slug for session {session_id}: '
                        f'{sess["doc_slug"]!r} vs {doc_slug!r} (ts={ts}). '
                        'Metadata trail is corrupt.'
                    )
                # ts is a decimal string like "1784587706.222199"; compare numerically.
                if float(ts) < float(sess['oldest_ts']):
                    sess['oldest_ts'] = ts
                if float(ts) > float(sess['newest_ts']):
                    sess['newest_ts'] = ts
                if kind == 'preamble':
                    sess['preamble_ts'] = ts
                elif kind == 'op':
                    thread_slug = payload.get('thread_slug')
                    if thread_slug:
                        sess['threads'][thread_slug] = ts
                # kind=='reply' or anything else: no map contribution.
            if not result.get('has_more'):
                break
            page_cursor = (result.get('response_metadata') or {}).get('next_cursor')
            if not page_cursor:
                break
        return {
            sid: RecoveredSession(
                session_id=sid,
                doc_slug=d['doc_slug'],
                preamble_ts=d['preamble_ts'],
                # Sort by ts numerically so consumers see channel post-order.
                thread_ts_by_slug=dict(sorted(
                    d['threads'].items(), key=lambda kv: float(kv[1]),
                )),
                oldest_ts=d['oldest_ts'],
                newest_ts=d['newest_ts'],
            )
            for sid, d in partial.items()
        }

    def list_channels_by_name(self) -> dict[str, str]:
        """Return ``{name: id}`` for all channels this token can see.

        Paginates ``conversations.list`` across public + private + mpim
        (single-member private channels + multi-party DMs) types. Includes
        archived channels — recovering from an archived staging PC is a
        real use case. Result cached per-client instance because channel
        lists change slowly and one CLI invocation is one client's lifetime.

        Requires ``channels:read`` (public) and ``groups:read`` (private)
        scopes on the token. `groups:read` is granted implicitly with
        `groups:write` — but ``channels:read`` needs to be added
        explicitly if the token doesn't have it (Slack raises
        ``missing_scope`` otherwise).
        """
        if self._channels_by_name_cache is not None:
            return self._channels_by_name_cache
        result: dict[str, str] = {}
        cursor: str | None = None
        while True:
            params: dict = {
                'types': 'public_channel,private_channel,mpim',
                'limit': 1000,
                # In a query string, booleans must be JSON-style strings.
                'exclude_archived': 'false',
            }
            if cursor:
                params['cursor'] = cursor
            r = self._request('conversations.list', params)
            for c in r.get('channels', []):
                name = c.get('name')
                cid = c.get('id')
                if name and cid:
                    result[name] = cid
            cursor = (r.get('response_metadata') or {}).get('next_cursor')
            if not cursor:
                break
        self._channels_by_name_cache = result
        return result

    def fetch_workspace_emoji(self) -> dict[str, str]:
        """Fetch this workspace's custom emoji map (name → URL).

        Slack's ``emoji.list`` returns ``{name: value}`` where ``value`` is
        one of: a URL (custom PNG/GIF), ``alias:other-name``, or ``-1``
        (deleted). Follow aliases to their canonical URL; drop deleted and
        broken-alias entries. Names Slack allows: ``[a-z0-9_+-]``.
        """
        result = self._request('emoji.list', {})
        raw = result.get('emoji', {})
        resolved: dict[str, str] = {}
        for name, val in raw.items():
            target = val
            seen = {name}
            while isinstance(target, str) and target.startswith('alias:'):
                alias = target[len('alias:'):]
                if alias in seen:
                    target = None  # cycle; drop
                    break
                seen.add(alias)
                target = raw.get(alias)
            if isinstance(target, str) and target.startswith('http'):
                resolved[name] = target
        return resolved

    def _download_url(self, url: str, dest: Path) -> None:
        """Fetch ``url`` and write bytes to ``dest``. No auth needed for
        emoji.slack-edge.com URLs."""
        dest.write_bytes(_http.fetch_bytes(url, label=f"GET emoji {dest.name}"))

    def _resolve_custom_emoji(
        self,
        doc: Doc,
        state: SessionState,
        session_dir: Path,
        download: bool = True,
    ) -> Doc:
        """Substitute custom `:name:` refs → `![:name:](emoji-<name>.<ext>)`.

        For each unique custom shortcode found in the doc, ensure a local
        emoji file exists in ``session_dir`` — download from Slack if not
        cached. Missing names (not in workspace or fetch failed) pass
        through as literal ``:name:``. Mutates ``state.workspace_emoji``;
        caller saves.

        ``download=False`` computes the same substitution (the filename is
        deterministic given the workspace URL) but writes nothing to
        ``session_dir`` — for read-only observations (`fetch`, `diff`, the
        push/promote gates), which must render the same text `pull` would
        write while touching no files.

        `emoji.list` is fetched at most once per call, and only when an
        unknown shortcode is seen. State cache holds across sessions. If
        the token lacks the ``emoji:read`` scope, prints a one-time hint
        via ``self._emoji_scope_warned`` and no-ops.
        """
        all_names: set[str] = set()
        if doc.preamble:
            all_names |= find_custom_shortcodes(doc.preamble)
        for thread in doc.threads:
            for m in thread.messages:
                all_names |= find_custom_shortcodes(m.content)

        unknown = all_names - set(state.workspace_emoji)
        if unknown:
            workspace_urls: dict[str, str] = {}
            try:
                workspace_urls = self.fetch_workspace_emoji()
            except RuntimeError as e:
                # Missing scope is the common failure — surface it once with a
                # clear fix. Other errors also degrade to "leave shortcodes
                # literal" but we still warn.
                msg = str(e)
                if not getattr(self, '_emoji_scope_warned', False):
                    if 'missing_scope' in msg:
                        print(
                            f"warning: `emoji.list` denied ({msg.strip()}). "
                            f"Custom emoji ({sorted(unknown)}) will pass through as `:name:` text — "
                            f"add `emoji:read` to `THRDS_SLACK_TOKEN` to inline them as images.",
                            file=__import__('sys').stderr,
                        )
                    else:
                        print(f"warning: `emoji.list` failed: {msg}", file=__import__('sys').stderr)
                    self._emoji_scope_warned = True
            for name in unknown:
                url = workspace_urls.get(name)
                if not url:
                    continue  # not in workspace or fetch failed; leave literal
                # Ext from URL, stripped of any query string.
                ext = url.rsplit('.', 1)[-1].split('?', 1)[0].lower()
                if not ext or not ext.isalnum() or len(ext) > 5:
                    ext = 'png'  # sane fallback
                filename = f'emoji-{name}.{ext}'
                dest = session_dir / filename
                if download and not dest.exists():
                    try:
                        self._download_url(url, dest)
                    except Exception as e:
                        print(
                            f"warning: emoji download failed for :{name}: ({e})",
                            file=__import__('sys').stderr,
                        )
                        continue  # leave literal
                state.workspace_emoji[name] = filename

        # Substitute across all message content using state cache.
        def sub(text: str) -> str:
            return substitute_custom_emoji(text, state.workspace_emoji)

        return Doc(
            preamble=sub(doc.preamble) if doc.preamble else doc.preamble,
            threads=[
                DocThread(
                    slug=t.slug,
                    messages=[
                        DocMessage(content=sub(m.content), author=m.author, sender=m.sender)
                        for m in t.messages
                    ],
                )
                for t in doc.threads
            ],
        )

    def pull_thread_states(
        self,
        remote: Remote,
        state: SessionState,
        session_dir: Path | None = None,
        slugs: Iterable[str] | None = None,
        download_emoji: bool = True,
    ) -> list[DocThread]:
        """Fetch each thread's current state at one remote, in slug order.

        The remote-parameterized reader (`specs/remotes-model.md`): which
        threads to read, and from which channel, comes from each thread's
        pointer at ``remote.name`` — so a second staging-role remote reads its
        own pointers rather than being a declared fiction. What "read" means
        is the role's behavior:

        - **staging role**: observe the whole channel — every thread with a
          root there, foreign replies included. We own the channel, and a
          Slack-side edit (or deletion) must land as a version of that one
          thread's file.
        - **prod role**: read only threads whose *upstream* is this remote
          (a reopened thread is being revised in staging — its frozen prod
          copy is deliberately not pulled over the revision), and only *our
          own* messages there (``msg_ts``, falling back to the root ``ts``
          for entries predating the whitelist): the target is shared, and
          foreign replies are not ours to sync.

        ``slugs`` limits the fetch, for callers scoped to one thread.
        """
        only = None if slugs is None else set(slugs)
        if remote.role == STAGING:
            if remote.channel is None:
                raise ValueError(
                    f"No channel for remote {remote.name!r} — the session "
                    f"hasn't pushed a staging Doc yet."
                )
            roots = {
                slug: p.ts
                for slug, e in sorted(state.threads.items())
                if (p := e.remotes.get(remote.name)) is not None and p.ts is not None
            }
            with self._staging_controls(state):
                doc = self._pull_doc(remote.channel, None, roots, only=only)
        else:
            out: list[DocThread] = []
            for slug, entry in sorted(state.threads.items()):
                if entry.upstream != remote.name:
                    continue
                if only is not None and slug not in only:
                    continue
                p = entry.remotes.get(remote.name)
                if p is None:
                    continue
                channel = p.channel or remote.channel
                own = set(p.msg_ts or ([p.ts] if p.ts else []))
                root = p.thread_ts or p.ts
                if not own or root is None or channel is None:
                    continue
                prev_channel, self.channel = self.channel, channel
                try:
                    msgs = [m for m in self.list_messages(root) if m.id in own]
                except SlackApiError as e:
                    # Deleted in Slack: like a thread whose messages are all gone, there's nothing to pull.
                    if e.code != 'thread_not_found':
                        raise
                    print(
                        f"warning: {slug}: its posted thread ({root} in {channel}) is gone from Slack; not pulled",
                        file=sys.stderr,
                    )
                    continue
                finally:
                    self.channel = prev_channel
                if not msgs:
                    continue
                out.append(DocThread(
                    slug=slug,
                    messages=[DocMessage(content=join_reactions(m.content, m.reactions or None)) for m in msgs],
                ))
            doc = Doc(threads=out)
        if session_dir is not None:
            doc = self._resolve_custom_emoji(doc, state, session_dir, download=download_emoji)
        return doc.threads

    def adopt_reply(
        self,
        state: SessionState,
        slug: str,
        ts: str,
        session_dir: Path | None = None,
    ) -> tuple[int, DocMessage]:
        """Take the message at ``ts`` in ``slug``'s posted thread as one of ``slug``'s own (`slck adopt -r`).

        For a reply typed by hand in Slack with this token's identity. `promote_thread` reconciles only the
        messages recorded in the prod pointer's ``msg_ts``, so it leaves such a reply alone, and nothing else can
        edit it the thrds way. Adopting records ``ts`` there, in thread order, and returns its index among the
        slug's messages together with the message as `pull` would write it. The caller inserts it into the draft at
        that index: promote pairs draft messages with ``msg_ts`` by position, so appending a reply that sits
        between two of ours would plan an EDIT of each into the other. Raises `ValueError` when ``ts`` isn't an
        adoptable message of that thread; nothing is recorded then.
        """
        entry = state.threads.get(slug)
        p = entry.remotes.get(PROD) if entry is not None else None
        own = list(p.msg_ts or []) if p is not None else []
        root = (p.thread_ts or p.ts) if p is not None else None
        remote = remotes.resolve(state).get(PROD)
        channel = (p.channel if p is not None else None) or (remote.channel if remote is not None else None)
        if not own or root is None or channel is None:
            raise ValueError(f"{slug} has no posted messages on record: there's no posted thread to adopt a reply from")
        if ts in own:
            raise ValueError(f"{ts} is already {slug}'s message")
        for other, e in state.threads.items():
            q = e.remotes.get(PROD)
            if other != slug and q is not None and ts in (q.msg_ts or []):
                raise ValueError(f"{ts} is {other}'s message")
        prev, self.channel = self.channel, channel
        try:
            msgs = self.list_messages(root)
        finally:
            self.channel = prev
        m = next((x for x in msgs if x.id == ts), None)
        if m is None:
            raise ValueError(f"no message {ts} in {slug}'s posted thread ({root} in {channel})")
        if not m.editable:
            raise ValueError(f"{ts} was posted by someone else: promote can't edit it, so it can't be {slug}'s")
        index = [x.id for x in msgs if x.id in own or x.id == ts].index(ts)
        message = DocMessage(content=join_reactions(m.content, m.reactions or None))
        if session_dir is not None:
            doc = Doc(threads=[DocThread(slug=slug, messages=[message])])
            message = self._resolve_custom_emoji(doc, state, session_dir).threads[0].messages[0]
        p.msg_ts = sorted([*own, ts], key=lambda t: tuple(int(part) for part in t.split('.')))
        if index == 0 and p.thread_ts is not None:
            # Before every message of ours in a shared thread: it's now the first of ours (`posted_ts`). An owned
            # thread's root is always first and already ours.
            prev, self.channel = self.channel, channel
            try:
                p.url = self.permalink(ts)
            finally:
                self.channel = prev
            p.ts = ts
        return index, message

    def _resolve_chrome_channel(self, chrome: Chrome) -> str | None:
        """The channel id a parsed chrome line names, resolving ``#name`` if needed."""
        if chrome.channel is not None:
            return chrome.channel
        if chrome.channel_name is None:
            return None
        by_name = {n.lower(): cid for n, cid in self.list_channels_by_name().items()}
        return by_name.get(chrome.channel_name.lower())

    def pull_chrome_edits(
        self,
        state: SessionState,
        filenames: dict[str, str] | None = None,
    ) -> dict[str, ChromeEdit]:
        """Read each staged OP's chrome line and apply what it declares.

        The affordance chrome exists for, and the reason it can't live in
        blocks: editing "→ #some-channel" in Slack is how you point a draft
        somewhere else, and pasting a message permalink after the arrow aims
        it *into* that thread.

        Retargets and renames are both applied — see :class:`ChromeEdit` for
        why renaming is safe. Terminal threads are skipped: a `posted` thread's
        target is a record of where it went, not an instruction.
        """
        chrome_cfg = remotes.resolve(state)[STAGING].chrome
        if state.staging_channel is None or chrome_cfg is None or not chrome_cfg.any_enabled:
            return {}
        prev_channel, self.channel = self.channel, state.staging_channel
        edits: dict[str, ChromeEdit] = {}
        try:
            for slug, entry in sorted(state.threads.items()):
                if entry.staging_ts is None or entry.is_terminal:
                    continue
                line = self._live_chrome_line(entry.staging_ts)
                chrome = parse_chrome(line) if line else None
                if chrome is None:
                    continue
                was, now = entry.target, None
                channel = (
                    self._resolve_chrome_channel(chrome)
                    if chrome_cfg.target_link else None
                )
                if channel is not None:
                    candidate = ThreadTarget(channel=channel, thread_ts=chrome.thread_ts)
                    if candidate != was:
                        entry.target = candidate
                        now = candidate
                renamed = None
                if chrome.filename is not None and filenames is not None:
                    on_disk = filenames.get(slug)
                    if on_disk is not None and chrome.filename != on_disk:
                        renamed = chrome.filename
                if now is not None or renamed is not None:
                    edits[slug] = ChromeEdit(
                        slug=slug, target_was=was, target_now=now, renamed_to=renamed,
                    )
        finally:
            self.channel = prev_channel
        return edits

    def adopt_new_staging_threads(
        self,
        state: SessionState,
        session_dir: Path,
    ) -> list[AdoptedThread]:
        """Adopt top-level messages written straight into the staging channel.

        Starting a thread shouldn't require leaving Slack: post a draft in the
        staging channel, give it a chrome line naming where it's going, and the
        next pull turns it into a thread with its own file and state entry.

        A message qualifies only if it's ours, top-level, not already a known
        thread, and carries a chrome line — that last condition is what
        separates "a new draft" from "a note to self in the scratchpad".

        Oldest first, so several new drafts get indices in the order they were
        written. ``state`` gains an entry for each; the caller writes the files.

        Only in staging thrds created: a self-DM or adopted channel (``staging_kind``) is shared with every other
        session staged there, and a chrome line in it may be one of theirs. Adopting it would also leave it without
        the ``adopted`` mark, so `archive` would delete it. There, adoption is explicit (`adopt -s`, `init -f`).
        """
        if state.staging_channel is None or state.staging_kind is not None:
            return []
        known = {e.staging_ts for e in state.threads.values() if e.staging_ts is not None}
        user_id, bot_id = self.bot_ids
        files = thread_files(session_dir)
        taken = {f.name for f in files}
        index = next_index(files)
        adopted: list[AdoptedThread] = []
        prev_channel, self.channel = self.channel, state.staging_channel
        try:
            history = self.list_channel_history(state.staging_channel, limit=200)
            for raw in sorted(history, key=lambda m: m.get("ts", "")):
                ts = raw.get("ts")
                if ts is None or ts in known or raw.get("subtype"):
                    continue
                ours = raw.get("user") == user_id or (
                    bot_id is not None and raw.get("bot_id") == bot_id
                )
                if not ours:
                    continue
                text = _decode_entities(raw.get("text", ""))
                body, chrome = split_chrome(text)
                if chrome is None:
                    continue
                name = self._name_for_adopted(chrome, body, index, taken)
                parsed = parse_thread_filename(name)
                assert parsed is not None  # _name_for_adopted only emits valid names
                slug = parsed[1]
                if slug in state.threads:
                    continue
                taken.add(name)
                index = max(index, parsed[0] + 1)
                channel = self._resolve_chrome_channel(chrome)
                state.threads[slug] = ThreadEntry(
                    staging_ts=ts,
                    target=(
                        ThreadTarget(channel=channel, thread_ts=chrome.thread_ts)
                        if channel is not None else None
                    ),
                )
                with self._staging_controls(state):
                    messages = self._pull_thread_docmessages(ts)
                adopted.append(AdoptedThread(slug=slug, filename=name, thread=DocThread(messages=messages, slug=slug)))
        finally:
            self.channel = prev_channel
        return adopted

    @staticmethod
    def _name_for_adopted(
        chrome: Chrome,
        body: str,
        index: int,
        taken: set[str],
    ) -> str:
        """The ``NN-slug.md`` name for a thread adopted out of the staging channel.

        An explicit filename in the chrome line wins — that's the author saying
        what to call it and where to sort it. Otherwise the slug comes from the
        message's first line and the index is the next free one, so adopting
        never renumbers an existing thread.
        """
        if chrome.filename is not None:
            parsed = parse_thread_filename(chrome.filename)
            if parsed is not None:
                return dedupe_thread_filename(parsed[0], parsed[1], taken)
            # `cuda-graph.md` — a name without a number. The author cared what
            # it's called, not where it sorts, so take the next free index.
            stem = chrome.filename[:-3] if chrome.filename.endswith('.md') else ''
            if SLUG_RE.fullmatch(stem):
                return dedupe_thread_filename(index, stem, taken)
        return dedupe_thread_filename(index, slugify(body) or 'untitled', taken)

    def pull_doc_staging(
        self,
        state: SessionState,
        session_dir: Path | None = None,
    ) -> Doc:
        """Fetch the current state of the session's staging PC as a `Doc`.

        Uses the state's slug → ts pointers as the roots and ``conversations.replies``
        for each; foreign messages (colleague replies) come back with their
        ``author`` populated from ``users.info``. If ``session_dir`` is
        given, custom Slack emoji are downloaded there and referenced
        inline in the returned Doc (see ``_resolve_custom_emoji``).
        """
        if state.staging_channel is None:
            raise ValueError(
                "No staging channel — the session hasn't pushed a staging Doc yet."
            )
        doc = self._pull_doc(
            state.staging_channel,
            state.staging_preamble_ts,
            state.staging_threads,
        )
        if session_dir is not None:
            doc = self._resolve_custom_emoji(doc, state, session_dir)
        return doc

    def pull_doc_prod(
        self,
        state: SessionState,
        channel: str | None = None,
        session_dir: Path | None = None,
    ) -> Doc:
        """Fetch the current state of the doc on a real prod channel.

        ``channel`` overrides ``state.prod_channel`` if given; falls back to
        the pinned prod channel otherwise. Raises if neither is set. If
        ``session_dir`` is given, custom Slack emoji are downloaded there
        and referenced inline.
        """
        target = channel if channel is not None else state.prod_channel
        if target is None:
            raise ValueError(
                "No prod channel — pass channel= or set state.prod_channel first."
            )
        doc = self._pull_doc(
            target,
            state.prod_preamble_ts.get(target),
            state.prod_threads.get(target, {}),
        )
        if session_dir is not None:
            doc = self._resolve_custom_emoji(doc, state, session_dir)
        return doc
