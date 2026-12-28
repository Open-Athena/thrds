"""Moving a posted thread whose target changed (`specs/done/move-posted-thread.md`).

`retarget` aims a thread somewhere new while its posted messages stay where they are (`RemotePointer.posted_in`). The
next `promote` moves them: it posts at the target, records the new messages, then deletes the old copy. A
`MovePlan` is what that promote would delete, and what deleting it would cost: replies others left under an old root
(deleting it orphans them), others' reactions (it was seen), and messages this token didn't write (it can't delete
them). Slack doesn't say whether anyone *read* a message, so the plan can't either.
"""
from __future__ import annotations

from dataclasses import dataclass

from .state import ThreadTarget


@dataclass
class OldMessage:
    """One message of a thread's old copy, as Slack has it now.

    ``index`` is its place among the thread's messages (``[i]``), or None for one an earlier move left behind
    (`RemotePointer.superseded`). ``text`` is None when it's already gone. ``ours``: this token wrote it, so it can
    delete it. ``reactions``: others' reactions on it (emoji name → names). ``orphans``: replies under it, when it's a
    root, that aren't being deleted with it."""
    channel: str
    ts: str
    index: int | None
    text: str | None
    ours: bool = True
    reactions: dict[str, list[str]] | None = None
    orphans: int = 0

    @property
    def gone(self) -> bool:
        return self.text is None

    @property
    def label(self) -> str:
        return f'[{self.index}]' if self.index is not None else self.ts


def place_label(place: ThreadTarget) -> str:
    """Where a thread's messages are: ``C0X (top-level)``, or ``replies in C0X @ <ts>``."""
    return f'replies in {place.channel} @ {place.thread_ts}' if place.thread_ts else f'{place.channel} (top-level)'


def target_label(target: ThreadTarget) -> str:
    """Where a promote posts: ``reply into C0X @ <ts>``, or ``new thread in C0X``."""
    return f'reply into {target.channel} @ {target.thread_ts}' if target.thread_ts else f'new thread in {target.channel}'


@dataclass
class MovePlan:
    """What a promote deletes once it has posted at ``to``: the thread's old copy at ``frm`` (None when nothing
    moves, only messages an earlier move left behind), and leftovers, in the order it deletes them (replies before
    their root). With ``keep`` (`promote -k`) it deletes none, recording the old copy as kept."""
    slug: str
    frm: ThreadTarget | None
    to: ThreadTarget
    old: list[OldMessage]
    keep: bool = False

    @property
    def header(self) -> str | None:
        """The plan's first line, for a move: both places."""
        return None if self.frm is None else f'move {self.slug}: {place_label(self.frm)} → {target_label(self.to)}'

    @property
    def deletes(self) -> list[OldMessage]:
        return [] if self.keep else [m for m in self.old if not m.gone]

    def lines(self, color: bool = False) -> list[str]:
        """The plan's section after the posts: what it deletes (as `Action.format` shows a DELETE), or keeps."""
        red, reset = ('\033[31m', '\033[0m') if color else ('', '')
        if self.keep:
            if self.frm is None:
                return []
            return [f'  keeping the old copy in {self.frm.channel} (-k): recorded as superseded, for `slck rm`', '  ---']
        if not self.deletes:
            return []
        where = f'the old copy from {self.frm.channel}' if self.frm is not None else 'what an earlier move left behind'
        out = [f'  then delete {where}:']
        for m in self.deletes:
            out.append(f'  DELETE {m.label} ({m.ts})' if m.index is not None else f'  DELETE {m.ts} in {m.channel}')
            out += [f'    {red}-{line}{reset}' for line in (m.text or '').split('\n')]
        return [*out, '  ---']

    def refusals(self, orphans_ok: bool = False) -> list[str]:
        """Why the promote won't run as planned: deleting would orphan others' replies (unless ``orphans_ok``), or
        this token can't delete a message."""
        out = []
        for m in self.deletes:
            if m.orphans and not orphans_ok:
                n = f"{m.orphans} repl{'y' if m.orphans == 1 else 'ies'}"
                out.append(
                    f"✗ {m.label} ({m.channel} {m.ts}) has {n} that aren't this thread's; deleting it orphans them "
                    f"(-o deletes it anyway, -k keeps the old copy)"
                )
            if not m.ours:
                out.append(
                    f"✗ {m.label} ({m.channel} {m.ts}) wasn't written by this token, so it can't delete it "
                    f"(-k posts anyway and keeps the old copy)"
                )
        return out

    def warnings(self) -> list[str]:
        """What the plan can see about who saw the old copy: others' reactions. And what's already gone."""
        out = []
        for m in self.deletes:
            if m.reactions:
                said = '; '.join(f":{name}: {', '.join(users)}" for name, users in m.reactions.items())
                out.append(f'⚠ {m.label} has reactions from others ({said}): it was seen')
        out += [f'note: {m.label} ({m.channel} {m.ts}) is already gone' for m in self.old if m.gone]
        return out
