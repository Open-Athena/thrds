"""`slck watch` (`thrds slack watch`): act on a session's ready-state controls in Slack (``specs/done/reactions.md`` §3).

Polls each staged thread (one ``conversations.replies`` read each) and acts on what `thrds.watch` finds there:

- 🟢 on the OP marks the thread ``ready`` and arms its promote: the plan `slck promote` prints, then a y/N prompt in
  this terminal. Nothing is posted without a ``y``, and there's no ``-y``.
- 🔴 on the OP marks it ``draft``; while it's there, a ``push`` is refused.
- ``@thrds push`` is the same promote, plan and prompt.
- ``@thrds retarget <#channel or link>`` is `slck retarget`.
- ``@thrds archive`` is `slck archive`, asking first; the watch ends once staging is gone.

A promote also needs the thread's file to say what its staged copy does, so what gets posted is what was reviewed
in Slack; otherwise the watcher says to `pull` or `push` first.

Each change of mark, and each command, is acted on once: ``thrds.yml`` records them in the thread's staging pointer,
so a restarted watcher picks up where the last one stopped. No hosted bot: this runs where the session lives.
"""
from __future__ import annotations

import time
from collections.abc import Callable, Iterable
from pathlib import Path

from click import Abort, ClickException, UsageError, command, echo, option

from .md import parse_thread
from .reactions import split as split_reactions
from .slack import SlackApiError, SlackClient
from .state import STATE_PATH, SessionState
from .threadfile import thread_files
from .tracking import STAGING
from .watch import ARCHIVE, DRAFT, GLYPHS, PUSH, READY, RETARGET, Command, Mark, events, ready_mark, transient

DEFAULT_INTERVAL = 20.0
MAX_INTERVAL = 600.0
USAGE = '`push`, `retarget <#channel or link>` or `archive`'


def err(*msg) -> None:
    echo(' '.join(str(m) for m in msg), err=True)


def run(
    poll: Callable[[], bool],
    interval: float,
    *,
    once: bool = False,
    sleep: Callable[[float], None] | None = None,
) -> None:
    """Call ``poll`` every ``interval`` seconds until it returns False (or once). A rate limit, or Slack or the network
    failing, once `SlackClient`'s own retries ran out (they wait out each ``Retry-After``), doubles the wait, up to
    `MAX_INTERVAL`; a clean poll resets it. Any other failure ends the watch, as does any failure with ``once``."""
    delay = interval
    while True:
        try:
            if not poll():
                return
            delay = interval
        except SlackApiError as e:
            if once or not transient(e.code):
                raise
            delay = min(delay * 2, MAX_INTERVAL)
            err(f'watch: {e.code}; polling again in {delay:g}s')
        if once:
            return
        (sleep or time.sleep)(delay)


class Watcher:
    """One session's watch: `poll` reads every staged thread and acts on what changed."""

    def __init__(self, client: SlackClient, session_dir: Path):
        self.client = client
        self.session_dir = session_dir

    def poll(self) -> bool:
        """Act on each staged thread's new commands and mark; False once staging is gone."""
        from .cli import _load_state
        state = _load_state(expected_platform='slack')
        if state.staging_archived:
            err(f'the {state.staging_label} is archived; nothing left to watch')
            return False
        names = {tf.slug: tf.name for tf in thread_files(self.session_dir)}
        for slug, entry in sorted(state.threads.items()):
            p = entry.remotes.get(STAGING)
            if p is None or p.ts is None:
                continue
            try:
                raw = self.client.list_thread_raw(state.staging_channel, p.ts)
            except SlackApiError as e:
                if e.code != 'thread_not_found':
                    raise
                # Its OP was deleted in Slack; `pull` takes that as the thread going away.
                continue
            for ev in events(raw, p, state.bot_user, entry.is_terminal):
                name = names.get(slug, f'{slug}.md')
                if isinstance(ev, Command):
                    go_on = self.command(state, slug, name, ev, raw)
                    p.watched = ev.ts
                    what = f'`{ev.text}`' if ev.text else 'a bare mention'
                else:
                    go_on = self.mark(state, slug, name, ev, raw)
                    p.mark = ev.mark
                    what = GLYPHS.get(ev.mark, f'no {GLYPHS[READY]}/{GLYPHS[DRAFT]}')
                self.save(state, f'thrds: watch {slug}: {what}')
                if not go_on:
                    return False
        return True

    def save(self, state: SessionState, message: str) -> None:
        from .cli import _autocommit
        state.save()
        _autocommit(self.session_dir, [str(STATE_PATH)], message)

    def who(self, users: Iterable[str | None]) -> str:
        return ', '.join(self.client._user_name_or_id(u) for u in users if u is not None) or 'someone'

    def command(self, state: SessionState, slug: str, name: str, cmd: Command, raw: list[dict]) -> bool:
        """Run one command; False if it ended the watch (staging archived)."""
        from .cli import _archive, _retarget
        err(f"{name}: {f'`{cmd.text}`' if cmd.text else 'a bare mention'} from {self.who([cmd.user])}")
        if cmd.verb == PUSH and not cmd.args:
            self.attempt(lambda: self.arm(state, slug, name, raw))
        elif cmd.verb == RETARGET and len(cmd.args) == 1:
            self.attempt(lambda: _retarget(self.client, state, slug, cmd.args[0]))
        elif cmd.verb == ARCHIVE and not cmd.args:
            self.attempt(lambda: _archive(state, adopted=False, force=False, yes=False, client=self.client, ask=True))
            staged = any((p := e.remotes.get(STAGING)) is not None and p.ts is not None for e in state.threads.values())
            return staged and not state.staging_archived
        else:
            err(f'  not a command; try {USAGE}')
        return True

    def mark(self, state: SessionState, slug: str, name: str, ev: Mark, raw: list[dict]) -> bool:
        """Apply a change of the OP's mark: 🔴 → ``draft``; 🟢 → ``ready``, then arm the promote."""
        if ev.mark is None:
            return True
        entry = state.thread(slug)
        change = f'{entry.state} → {ev.mark}' if entry.state != ev.mark else ev.mark
        entry.state = ev.mark
        state.save()
        err(f'{name}: {GLYPHS[ev.mark]} from {self.who(ev.users)}: {change}')
        if ev.mark == READY:
            self.attempt(lambda: self.arm(state, slug, name, raw))
        return True

    def arm(self, state: SessionState, slug: str, name: str, raw: list[dict]) -> None:
        """`slck promote <slug>`, asking first, once nothing says the thread isn't ready."""
        from .cli import _promote
        if ready_mark(raw[0].get('reactions'))[0] == DRAFT:
            raise UsageError(f'its OP is marked {GLYPHS[DRAFT]} (not ready); remove that first')
        if self.staged_differs(state, slug, name):
            raise UsageError(
                f'{name} differs from its staged copy; `slck pull` (edited in Slack) or `slck push` (edited here) '
                f'first, so what gets posted is what was reviewed'
            )
        _promote(state, slug, client=self.client)

    def staged_differs(self, state: SessionState, slug: str, name: str) -> bool:
        """Whether the thread's file and its staged copy hold different messages (frontmatter, senders and reactions
        lines aside: Slack's copy can't carry the first two, and the third is applied by the promote)."""
        from . import remotes
        from .cli import _observed_text
        path = self.session_dir / name
        staged = _observed_text(self.client, state, self.session_dir, remotes.resolve(state)[STAGING], slug, name)

        def messages(text: str) -> list[tuple[str, str | None]]:
            return [(split_reactions(m.content)[0], m.author) for m in parse_thread(text).thread.messages] if text else []

        return messages(path.read_text() if path.exists() else '') != messages(staged)

    @staticmethod
    def attempt(action: Callable[[], None]) -> None:
        """Run one command or arm; report a refusal or a declined prompt, and carry on watching. A transient Slack
        failure propagates, leaving the event unrecorded, so the next poll tries it again."""
        try:
            action()
        except Abort:
            err('  declined')
        except ClickException as e:
            err(f'  not done: {e.format_message()}')
        except SlackApiError as e:
            if transient(e.code):
                raise
            err(f'  failed: {e}')


@command('watch')
@option('-i', '--interval', type=float, default=DEFAULT_INTERVAL, show_default=True, help=f'Seconds between polls; a rate limit doubles it, up to {MAX_INTERVAL:g}, until a poll gets through.')
@option('-o', '--once', is_flag=True, help='Poll once, act on what is there, and exit.')
def watch_cmd(interval: float, once: bool):
    """Act on the ready-state controls in this session's staging threads (`specs/done/reactions.md` §3).

    🟢 on a thread's OP marks it ready and arms its promote: the plan is printed here and posting waits for a `y`
    (there's no `-y`: a tap in Slack never publishes by itself). 🔴 marks it a draft. A reply that starts by
    mentioning the app's bot user is a command: `push` (the same promote), `retarget <#channel or link>`, `archive`.
    Commands need the bot user, resolved from `THRDS_SLACK_BOT_TOKEN` and recorded in `thrds.yml`; `pull` and `push`
    then leave command replies out of the draft.

    Each mark change and command is acted on once, recorded in `thrds.yml`, so a restart doesn't repeat one.
    """
    from .cli import SLACK_BOT_TOKEN_ENV, _bot_user_id, _load_state, _make_slack_client, _require_per_thread
    state = _load_state(expected_platform='slack')
    _require_per_thread(state)
    if state.staging_channel is None:
        raise UsageError('nothing is staged yet; `slck push` first')
    if state.staging_archived:
        raise UsageError(f'the {state.staging_label} is archived; nothing to watch')
    client = _make_slack_client()
    watcher = Watcher(client, Path.cwd())
    try:
        bot = _bot_user_id()
    except SlackApiError as e:
        raise ClickException(f'{SLACK_BOT_TOKEN_ENV}: {e}')
    if bot is not None and bot != state.bot_user:
        state.bot_user = bot
        watcher.save(state, f'thrds: watch: the app bot user is {bot}')
    every = 'once' if once else f'every {interval:g}s; Ctrl-C stops'
    err(f'watching the {state.staging_label} ({every}): {GLYPHS[READY]} on an OP arms its promote, {GLYPHS[DRAFT]} marks it a draft')
    if state.bot_user is None:
        err(f'  commands are off: no {SLACK_BOT_TOKEN_ENV} to find the app bot user they mention')
    else:
        err(f'  commands: reply <@{state.bot_user}> {USAGE}')
    try:
        run(watcher.poll, interval, once=once)
    except KeyboardInterrupt:
        err('watch: stopped')
