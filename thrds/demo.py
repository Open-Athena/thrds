"""`slck demo`: a scripted, live end-to-end run against a scratch channel (`specs/live-e2e-demo.md`).

It replays the hand-driven check that validated the 2026-08-19 promote fix (`specs/done/promote-shared-thread-safety.md`):
promote a session's thread as replies into a thread that already holds other people's messages and your own, re-promote
an edit, and check that only the session's messages were posted and edited. With the app's bot token, the bot then
reacts to the posted messages, and `pull` must record that in the session (`specs/reactions.md` §2). Each step runs
the CLI's own verbs in-process, from the session dir, so the demo exercises exactly what users run; their output
passes through, and is also captured to read the plans back.
"""
from __future__ import annotations

import io
import os
import re
import shlex
import shutil
import sys
import tempfile
import time
from contextlib import chdir, redirect_stderr, redirect_stdout
from dataclasses import dataclass
from pathlib import Path

import click

from .slack import SlackApiError

SLUG = 'demo'
OP_TEXT = "thrds demo: the session's OP, promoted as a reply into the bystander thread."
REPLY_TEXT = "The session's second message. Step 4 edits this one."
REPLY_EDITED = "The session's second message. Step 4 edited this one."


def err(*msg) -> None:
    click.echo(' '.join(str(m) for m in msg), err=True)


@dataclass(frozen=True)
class Check:
    name: str
    ok: bool
    detail: str = ''

    def line(self) -> str:
        return f"{'✓' if self.ok else '✗'} {self.name}" + (f": {self.detail}" if self.detail else '')


class _Tee(io.TextIOBase):
    """A stream that writes through to ``out`` and keeps a copy in ``buf``."""

    def __init__(self, out, buf: io.StringIO):
        self.out = out
        self.buf = buf

    def write(self, s: str) -> int:
        self.out.write(s)
        self.buf.write(s)
        return len(s)

    def flush(self) -> None:
        self.out.flush()

    def isatty(self) -> bool:
        return False


class StepFailed(Exception):
    """A verb the demo ran exited nonzero."""


def verb(cwd: Path, *args: str) -> str:
    """Run ``slck <args>`` in-process from ``cwd``; returns what it wrote, stdout and stderr interleaved (it also goes
    to the terminal)."""
    from .cli import slack_cli

    err(f'$ slck {shlex.join(args)}')
    buf = io.StringIO()
    out, errs = _Tee(sys.stdout, buf), _Tee(sys.stderr, buf)
    with chdir(cwd), redirect_stdout(out), redirect_stderr(errs):
        try:
            code = slack_cli.main(args=list(args), prog_name='slck', standalone_mode=False)
        except SystemExit as e:
            code = e.code
    if code not in (None, 0):
        raise StepFailed(f'`slck {shlex.join(args)}` exited {code}')
    return buf.getvalue()


_PLAN_RE = re.compile(r'^\s+(post|edit|skip|delete) \[(\d+)\]', re.IGNORECASE)


def plan(output: str) -> list[str]:
    """The plan lines in a verb's output, as ``POST [0]`` etc."""
    return [f'{m[1].upper()} [{m[2]}]' for line in output.splitlines() if (m := _PLAN_RE.match(line))]


def status_row(output: str, filename: str) -> list[str]:
    """``filename``'s row in `slck status` output, split into its five columns."""
    rows = [line.split('\t') for line in output.splitlines() if line.startswith(f'{filename}\t')]
    if len(rows) != 1:
        raise ValueError(f'status listed {filename} {len(rows)} times')
    return rows[0]


def _on(client, channel: str):
    """``client`` aimed at ``channel``. Verbs reset a client's channel as they go, so each call re-aims it."""
    client.channel = channel
    return client


def _thread(client, channel: str, root: str) -> list[dict]:
    """The thread at ``root`` as Slack stores it, reduced to what the checks compare: ts, author and text."""
    r = client._request('conversations.replies', {'channel': channel, 'ts': root}, method='GET')
    return [{'ts': m['ts'], 'user': m.get('user'), 'bot_id': m.get('bot_id'), 'text': m.get('text')} for m in r['messages']]


def _changed(before: list[dict], after: list[dict]) -> str:
    """Which of ``before``'s messages ``after`` no longer holds as they were: ``<ts> deleted`` / ``<ts> edited``."""
    now = {m['ts']: m for m in after}
    return ', '.join(f"{b['ts']} {'deleted' if b['ts'] not in now else 'edited'}" for b in before if now.get(b['ts']) != b)


def run(channel: str, *, staging: str = 'dm', keep: bool = False) -> list[Check]:
    """Run the demo against ``channel``; returns its checks, after printing the scorecard."""
    from . import cli as c

    user = c._make_slack_client()
    ch = c._resolve_channel(user, channel)
    bot_token = os.environ.get(c.SLACK_BOT_TOKEN_ENV)
    bot = c.SlackClient(token=bot_token, channel=ch) if bot_token else None
    checks: list[Check] = []
    stamp = time.strftime('%Y-%m-%d %H:%M')
    work = Path(tempfile.mkdtemp(prefix='slck-demo-'))
    sess = work / 'slck' / SLUG
    posted: list[str] = []  # (ts) the session's prod messages, for cleanup
    mine: list[str] = []  # bystanders posted with your token
    theirs: list[str] = []  # bystanders posted with the bot's
    clean = False
    op: str | None = None

    def check(name: str, ok: bool, detail: str = '') -> None:
        checks.append(Check(name, ok, '' if ok else detail))
        err(checks[-1].line())

    try:
        err(f'\n== 1. Bystanders in {ch}')
        op_poster = bot or user
        op = _on(op_poster, ch).post(f'thrds demo {stamp}: a bystander thread. The demo checks its replies come through untouched.', raw=True).id
        (theirs if bot else mine).append(op)
        if bot:
            theirs.append(_on(bot, ch).post('A reply from someone else (the app bot).', thread_id=op, raw=True).id)
        else:
            err(f'  (no {c.SLACK_BOT_TOKEN_ENV}: no bystander from someone else, only yours)')
        mine.append(_on(user, ch).post('A reply of yours, posted outside any session.', thread_id=op, raw=True).id)
        bystanders = _thread(user, ch, op)
        err(f'  thread {op}: {len(bystanders)} message(s)')

        err(f'\n== 2. Session (staging: {staging})')
        (work / f'{SLUG}.md').write_text(f'=== {SLUG}\n{OP_TEXT}\n\n+++\n\n{REPLY_TEXT}\n')
        verb(work, 'init', '-G', '-s', staging, f'{SLUG}.md')
        verb(sess, 'migrate')
        got = plan(verb(sess, 'push'))
        check('push stages both messages', got == ['POST [0]', 'POST [1]'], f'planned {got}')

        err("\n== 3. Promote into the bystanders' thread")
        target = ('-c', ch, '-t', op)
        got = plan(verb(sess, 'promote', SLUG, *target, '-n'))
        check('promote only appends', got == ['POST [0]', 'POST [1]'], f'planned {got}')
        verb(sess, 'promote', SLUG, *target, '-y')
        after = _thread(user, ch, op)
        posted = [m['ts'] for m in after if m['ts'] not in {b['ts'] for b in bystanders}]

        err('\n== 4. Re-promote an edit')
        verb(sess, 'reopen', SLUG)
        f = sess / f'01-{SLUG}.md'
        f.write_text(f.read_text().replace(REPLY_TEXT, REPLY_EDITED))
        verb(sess, 'push')
        got = plan(verb(sess, 'promote', SLUG, *target, '-n'))
        check('re-promote edits only the changed message', got == ['SKIP [0]', 'EDIT [1]'], f'planned {got}')
        verb(sess, 'promote', SLUG, *target, '-y')

        err('\n== 5. Bystanders intact')
        after = _thread(user, ch, op)
        n = len(bystanders)
        check('bystanders are as posted', after[:n] == bystanders, _changed(bystanders, after))
        got = [m['text'] for m in after[n:]]
        check("the session's messages follow them", got == [OP_TEXT, REPLY_EDITED], f'found {got}')

        err('\n== 6. Round trip')
        reacted = False
        if bot:
            # By position in what step 3 posted, so a promote that posted the wrong messages fails the check below
            # rather than the demo.
            try:
                for ts, emoji_name in zip(posted, ('+1', 'white_check_mark')):
                    _on(bot, ch).add_reaction(ts, emoji_name)
                reacted = True
                err(f"  the bot reacted to {len(posted[:2])} of the session's posted messages")
            except SlackApiError as e:
                # The bot's documented setup is `chat:write` alone; this check is the only use of a second scope.
                if e.code != 'missing_scope':
                    raise
                err(f"  (the bot token lacks `reactions:write`: no reactions from someone else for `pull` to record)")
        out = verb(sess, 'pull')
        check('pull finds nothing new', 'no content changes from Slack' in out.splitlines(), 'pull reported changes')
        if reacted:
            name = bot._request('auth.test', method='POST')['user']
            got = status_row(verb(sess, 'status'), f.name)[4]
            check("pull records the bot's reactions", got == f'👍 {name}; [1] ✅ {name}', f'status shows {got!r}')
        clean = all(k.ok for k in checks)
    except Exception as e:  # noqa: BLE001 — a failed step is a failed check; the scorecard still prints
        check('the demo ran to the end', False, f'{type(e).__name__}: {e}')

    if keep or not clean:
        err(f"\n== Kept{'' if keep else ' (a check failed)'}: session {sess}; bystander thread {op} in {ch}")
    else:
        err('\n== 7. Cleanup')
        for ts in [*reversed(posted), *reversed(mine)]:
            _on(user, ch).delete(ts, orphans_ok=True)
        for ts in reversed(theirs):
            _on(bot, ch).delete(ts, orphans_ok=True)
        err(f'  deleted {len(posted) + len(mine) + len(theirs)} message(s) from {ch}')
        verb(sess, 'archive', '-y')
        shutil.rmtree(work)

    ok = sum(k.ok for k in checks)
    err(f'\n{ok}/{len(checks)} checks passed')
    for k in checks:
        err(f'  {k.line()}')
    return checks
