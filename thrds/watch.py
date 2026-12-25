"""Ready-state controls on a session's staging threads (``specs/done/reactions.md`` §3), as `slck watch` reads them.

Two controls, both on a thread's staged copy:

- **Reactions on the OP**: 🔴 marks it a draft (not ready), 🟢 ready. 🟢 arms the thread's promote: the watcher shows
  the plan and asks in its terminal, so a tap alone never publishes. 🔴 wins while both are there.
- **Commands**: a reply typed in Slack that starts by mentioning the app's bot user, ``@thrds push``, ``@thrds
  retarget #channel`` (or a link to a channel or a message), ``@thrds archive``. In the text Slack stores, the mention
  is ``<@U…>``.

Both are read from the raw messages of one ``conversations.replies`` read, and compared against the thread's staging
pointer (`thrds.state.RemotePointer`): ``mark`` is the ready mark the watcher last acted on, ``watched`` the newest
command it handled. So a watcher acts on a change of mark, and on each command, once, across restarts.

Neither control is draft content (`SlackClient._staging_controls`): `pull` leaves a command out of the thread's file
and `push` leaves it in place, and the OP's 🟢 / 🔴 aren't read back into its reactions line or removed by converging
it. Spotting a command needs the bot user, which `watch` records in ``thrds.yml`` (``bot_user``).
"""
from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from thrds.state import RemotePointer

READY = 'ready'
DRAFT = 'draft'
# Slack's names for 🟢 and 🔴, and the `emoji` package's (which a reaction added through the API may carry).
READY_NAMES = ('large_green_circle', 'green_circle')
DRAFT_NAMES = ('red_circle', 'large_red_circle')
GLYPHS = {READY: '🟢', DRAFT: '🔴'}

PUSH = 'push'
RETARGET = 'retarget'
ARCHIVE = 'archive'
VERBS = (PUSH, RETARGET, ARCHIVE)


def parse_command(text: str, bot_user: str) -> tuple[str, tuple[str, ...]] | None:
    """``(verb, args)`` from a message that starts by mentioning ``bot_user`` (``<@U…> retarget <#C…|eng>``), else
    ``None``. The verb is lowercased; a bare mention has verb ``''``."""
    m = re.match(rf'\s*<@{re.escape(bot_user)}(?:\|[^>]*)?>(?P<rest>.*)', text, re.S)
    if m is None:
        return None
    words = m['rest'].split()
    return (words[0].lower(), tuple(words[1:])) if words else ('', ())


def is_command(raw: dict, bot_user: str | None) -> bool:
    """Whether a raw Slack message is a command for the watcher: a reply, typed in Slack (a message thrds sent
    carries metadata), whose text starts by mentioning ``bot_user``."""
    if bot_user is None or raw.get('thread_ts') in (None, raw.get('ts')) or raw.get('metadata'):
        return False
    return parse_command(raw.get('text') or '', bot_user) is not None


def is_mark(name: str) -> bool:
    """Whether reaction ``name`` is a ready mark (🟢 or 🔴)."""
    return name in READY_NAMES or name in DRAFT_NAMES


def ready_mark(reactions: Sequence[dict] | None) -> tuple[str | None, tuple[str, ...]]:
    """``(mark, users)`` from an OP's raw reactions: ``draft`` for 🔴, ``ready`` for 🟢 (🔴 wins: not ready until
    it's gone), else ``None``; and the users who reacted with it, in Slack's order."""
    for mark, names in ((DRAFT, DRAFT_NAMES), (READY, READY_NAMES)):
        users = tuple(u for r in reactions or () if r.get('name') in names for u in r.get('users') or ())
        if users:
            return mark, users
    return None, ()


@dataclass(frozen=True)
class Command:
    """A command reply: its ts, who wrote it, and what it says."""
    ts: str
    user: str | None
    verb: str
    args: tuple[str, ...] = ()

    @property
    def text(self) -> str:
        return ' '.join((self.verb, *self.args))


@dataclass(frozen=True)
class Mark:
    """The OP's ready mark changed: what it is now (``None``: neither 🟢 nor 🔴), and who reacted."""
    mark: str | None
    users: tuple[str, ...] = ()


def _ts(ts: str) -> tuple[int, int]:
    seconds, _, micros = ts.partition('.')
    return int(seconds), int(micros or 0)


def events(raw: Sequence[dict], pointer: RemotePointer, bot_user: str | None, terminal: bool) -> list[Command | Mark]:
    """What to act on in one staged thread (``raw``: its messages as ``conversations.replies`` returns them, OP
    first), given its staging ``pointer``: each command after ``pointer.watched``, oldest first, then the OP's ready
    mark if it differs from ``pointer.mark``.

    Commands come first because they're explicit and ordered: a ``retarget`` and then a 🟢 should promote to the
    new target. A ``terminal`` (posted or dropped) thread's mark is ignored: posting it is done, and dropping it is
    a decision a tap shouldn't reverse."""
    if not raw:
        return []
    out: list[Command | Mark] = []
    after = _ts(pointer.watched) if pointer.watched is not None else None
    for m in raw[1:]:
        if after is not None and _ts(m['ts']) <= after:
            continue
        if not is_command(m, bot_user):
            continue
        verb, args = parse_command(m.get('text') or '', bot_user)
        out.append(Command(ts=m['ts'], user=m.get('user'), verb=verb, args=args))
    if not terminal:
        mark, users = ready_mark(raw[0].get('reactions'))
        if mark != pointer.mark:
            out.append(Mark(mark=mark, users=users))
    return out


def transient(code: str) -> bool:
    """Whether a Slack failure (a `SlackApiError` code) is worth polling again for: a rate limit, or Slack or the
    network failing, once `SlackClient`'s own retries ran out."""
    return code in ('http_429', 'ratelimited', 'timeout', 'transport_error', 'invalid_response') or code.startswith('http_5')
