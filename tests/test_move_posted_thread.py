"""`promote` moves a posted thread whose target changed (`specs/done/move-posted-thread.md`): it posts at the new
target, then deletes the old copy, after checking what deleting it would cost.

Runs against `FakeWorkspace` (an in-memory Slack behind a real `SlackClient`), from a session made out of a hand draft
in the self-DM, first promoted as a new thread in `PROD`.
"""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
import yaml

from tests import test_self_dm_staging as dm
from tests.test_self_dm_staging import _link, _lines, _run
from thrds import SessionState, ThreadEntry, ThreadTarget
from thrds.plans import plan_json
from thrds.slack import SlackApiError
from thrds.state import Superseded

ws, drafted = dm.ws, dm.drafted

PROD = 'C0PROD'
PAT = 'U0PAT'
TEXTS = ['Draft OP', 'Reply one', 'Reply two']


def _posted(ws) -> list[str]:
    """``launch`` promoted to `PROD` as a new thread, then reopened: its messages' ts, root first."""
    state = SessionState.load()
    state.prod_channel = PROD
    state.save()
    _run('promote', '-y', 'launch')
    _run('reopen', 'launch')
    ws.calls.clear()
    return SessionState.load().thread('launch').posted_msg_ts


def _deletes(posted: list[str], channel: str = PROD) -> list[str]:
    """The plan's lines for deleting the old copy ``posted``, last message first."""
    return [
        f'  then delete the old copy from {channel}:',
        *(line for i in reversed(range(len(posted))) for line in (f'  DELETE [{i}] ({posted[i]})', f'    -{TEXTS[i]}')),
    ]


POSTS = [line for i, t in enumerate(TEXTS) for line in (f'  POST [{i}]', f'    +{t}')]


def test_promote_n_plans_moving_a_top_level_thread_into_a_reply(drafted, ws):
    """The motivating case: a thread posted top-level, then retargeted into someone else's message in the same
    channel. The plan posts the replies there and deletes the old copy; before, it only posted."""
    posted = _posted(ws)
    question = ws.add(PROD, 'A question', user=PAT)
    _run('retarget', 'launch', _link(PROD, question))
    ws.calls.clear()
    assert _lines(_run('promote', '-n', 'launch')) == [
        f'move launch: {PROD} (top-level) → reply into {PROD} @ {question}',
        '  ---',
        *POSTS,
        '  ---',
        *_deletes(posted),
        '  ---',
        "  ⚠ plan touches 3 existing message(s) (DELETE) — all must be this thread's own prior posts",
        '(dry run — nothing posted)',
    ]
    assert ws.writes() == []


def _git(*args: str) -> str:
    return subprocess.run(['git', *args], check=True, capture_output=True, text=True).stdout.strip()


def _pointer():
    return SessionState.load().thread('launch').remotes['prod']


def _retargeted(ws) -> tuple[list[str], str]:
    """``launch`` posted top-level in `PROD`, then aimed at someone else's message there: its messages' ts, and the
    message's."""
    posted = _posted(ws)
    question = ws.add(PROD, 'A question', user=PAT)
    _run('retarget', 'launch', _link(PROD, question))
    ws.calls.clear()
    return posted, question


NO_DM = "  (no THRDS_SLACK_BOT_TOKEN — no DM sent; posts made with your own token don't notify you)"


def test_promote_moves_the_thread_then_deletes_the_old_copy(drafted, ws):
    posted, question = _retargeted(ws)
    result = _run('promote', '-y', 'launch')
    replies = [m['ts'] for m in ws._thread(PROD, question)][1:]
    assert _lines(result)[-3:] == [
        f'posted launch: {replies[0]}',
        f'deleted 3 old message(s): {posted[2]}, {posted[1]}, {posted[0]}',
        NO_DM,
    ]
    assert ws.writes() == [
        *[('chat.postMessage', None)] * 3,
        ('chat.delete', posted[2]), ('chat.delete', posted[1]), ('chat.delete', posted[0]),
    ]
    assert (ws.texts(PROD, question), [ts for ts in posted if ts in ws.channels[PROD]]) == (['A question', *TEXTS], [])
    p = _pointer()
    assert (p.ts, p.msg_ts, p.channel, p.thread_ts, p.url, p.posted_in, p.superseded) == (
        replies[0], replies, PROD, question, f'{_link(PROD, replies[0])}?thread_ts={question}&cid={PROD}', None, None,
    )
    assert (SessionState.load().thread('launch').state, _git('log', '-1', '--format=%s')) == (
        'posted', f'thrds: move launch: {PROD} (top-level) → reply into {PROD} @ {question}',
    )
    # Moved: a re-promote finds the thread where it now is, and has nothing to do.
    assert _lines(_run('promote', '-n', 'launch'))[:2] == [f'promote launch → reply into {PROD} @ {question}', f'  note: already posted (ts {replies[0]}) — this will sync it in place']


def test_retarget_records_where_the_posted_copy_still_is_and_status_says_so(drafted, ws):
    posted = _posted(ws)
    question = ws.add(PROD, 'A question', user=PAT)
    result = _run('retarget', 'launch', _link(PROD, question))
    assert _lines(result) == [
        f'retargeted launch → {PROD} @ {question} (was {PROD})',
        '  updated the chrome line on its staged OP',
        f'  still posted {PROD} (top-level): `slck promote launch` moves it',
    ]
    prod = yaml.safe_load(Path('thrds.yml').read_text())['threads']['launch']['remotes']['prod']
    assert prod == {
        'ts': posted[0], 'msg_ts': posted, 'channel': PROD, 'thread_ts': question, 'url': _link(PROD, posted[0]),
        'posted_in': {'channel': PROD},
    }
    status = _run('status')
    assert (status.stdout, _lines(status)) == (
        f'01-launch.md\tdraft\t{PROD} @ {question}\t{_link(PROD, posted[0])}\t\n',
        [f'  01-launch.md: posted {PROD} (top-level), aimed at reply into {PROD} @ {question}: `slck promote launch` moves it'],
    )
    # Aimed back where it is: nothing to move.
    _run('retarget', 'launch', PROD)
    assert (_pointer().posted_in, _lines(_run('status'))) == (None, [''])


def test_promote_moves_replies_out_into_a_thread_of_their_own(drafted, ws):
    question = ws.add(PROD, 'A question', user=PAT)
    state = SessionState.load()
    state.thread('launch').target = ThreadTarget(channel=PROD, thread_ts=question)
    state.save()
    _run('promote', '-y', 'launch')
    _run('reopen', 'launch')
    posted = _pointer().msg_ts
    _run('retarget', 'launch', PROD)
    ws.calls.clear()
    assert _lines(_run('promote', '-n', 'launch'))[0] == f'move launch: replies in {PROD} @ {question} → new thread in {PROD}'
    _run('promote', '-y', 'launch')
    p = _pointer()
    assert (ws.texts(PROD, question), ws.texts(PROD, p.ts), p.thread_ts, p.posted_in) == (['A question'], TEXTS, None, None)
    assert [w for w in ws.writes() if w[0] == 'chat.delete'] == [('chat.delete', ts) for ts in reversed(posted)]


def test_promote_c_moves_a_posted_thread_to_another_channel(drafted, ws):
    state = SessionState.load()
    state.prod_channel = PROD
    state.save()
    _run('promote', '-y', 'launch')
    posted = _pointer().msg_ts
    ws.calls.clear()
    plan = _lines(_run('promote', '-n', '-c', 'C0NEW', 'launch'))
    assert (plan[0], plan[-3:]) == (
        f'move launch: {PROD} (top-level) → new thread in C0NEW',
        ['  ---', "  ⚠ plan touches 3 existing message(s) (DELETE) — all must be this thread's own prior posts", '(dry run — nothing posted)'],
    )
    _run('promote', '-y', '-c', 'C0NEW', 'launch')
    p = _pointer()
    assert (ws.texts('C0NEW', p.ts), sorted(ws.channels[PROD]), p.channel) == (TEXTS, [], 'C0NEW')
    assert posted != p.msg_ts


def test_promote_refuses_to_orphan_others_replies_under_the_old_root(drafted, ws):
    posted, question = _retargeted(ws)
    theirs = ws.add(PROD, 'Nice', user=PAT, thread_ts=posted[0])
    refusal = (
        f"  ✗ [0] ({PROD} {posted[0]}) has 1 reply that aren't this thread's; deleting it orphans them "
        f"(-o deletes it anyway, -k keeps the old copy)"
    )
    assert _lines(_run('promote', '-n', 'launch'))[-3:] == [
        refusal,
        "  ⚠ plan touches 3 existing message(s) (DELETE) — all must be this thread's own prior posts",
        '(dry run — nothing posted)',
    ]
    result = _run('promote', '-y', 'launch', code=1)
    assert (_lines(result)[-1], ws.writes()) == ('Error: not promoting launch: see ✗ above', [])
    _run('promote', '-y', '-o', 'launch')
    assert (sorted(ws.channels[PROD]), _pointer().superseded) == (sorted([question, theirs, *_pointer().msg_ts]), None)


def test_promote_warns_that_others_reacted_to_the_old_copy(drafted, ws):
    posted, _ = _retargeted(ws)
    ws.react(PROD, posted[1], 'eyes', user=PAT)
    assert _lines(_run('promote', '-n', 'launch'))[-3:] == [
        '  ⚠ [1] has reactions from others (:eyes: pat): it was seen',
        "  ⚠ plan touches 3 existing message(s) (DELETE) — all must be this thread's own prior posts",
        '(dry run — nothing posted)',
    ]


def test_promote_refuses_to_move_a_message_this_token_cant_delete(drafted, ws):
    """A message adopted as the thread's posted copy, written by someone else: only `-k` moves the thread then."""
    theirs = ws.add(PROD, 'Their answer', user=PAT)
    _run('adopt', '-c', PROD, '-t', theirs, 'launch')
    assert (_pointer().msg_ts, _pointer().url) == ([theirs], _link(PROD, theirs))
    _run('reopen', 'launch')
    _run('retarget', 'launch', 'C0NEW')
    ws.calls.clear()
    refusal = f"  ✗ [0] ({PROD} {theirs}) wasn't written by this token, so it can't delete it (-k posts anyway and keeps the old copy)"
    assert _lines(_run('promote', '-n', 'launch'))[-3] == refusal
    assert (_lines(_run('promote', '-y', 'launch', code=1))[-1], ws.writes()) == ('Error: not promoting launch: see ✗ above', [])
    result = _run('promote', '-y', '-k', 'launch')
    assert _lines(result)[-2] == f'kept the old copy in {PROD}: `slck status` lists it, `slck rm` deletes it'
    assert (ws.texts(PROD, theirs), _pointer().superseded) == (['Their answer'], [Superseded(channel=PROD, ts=theirs, kept=True)])


def test_keep_old_keeps_the_old_copy_until_rm(drafted, ws):
    posted, question = _retargeted(ws)
    assert _lines(_run('promote', '-n', '-k', 'launch'))[-4:] == [
        '  ---',
        f'  keeping the old copy in {PROD} (-k): recorded as superseded, for `slck rm`',
        '  ---',
        '(dry run — nothing posted)',
    ]
    _run('promote', '-y', '-k', 'launch')
    assert (
        [ts for ts in posted if ts in ws.channels[PROD]],
        _pointer().superseded,
        _git('log', '-1', '--format=%s'),
    ) == (
        posted,
        [Superseded(channel=PROD, ts=ts, kept=True) for ts in posted],
        f'thrds: move launch: {PROD} (top-level) → reply into {PROD} @ {question} (old copy kept)',
    )
    # A later promote leaves a kept copy alone.
    assert _lines(_run('promote', '-n', 'launch'))[-2:] == ['  ---', '(dry run — nothing posted)']
    rm = f'slck rm {PROD} {" ".join(posted)}'
    assert _lines(_run('status')) == [f'  01-launch.md: old copy in {PROD} (3 message(s), kept by `promote -k`): `{rm}` deletes it']
    _run('rm', PROD, *reversed(posted))
    assert (_pointer().superseded, _git('log', '-1', '--format=%s')) == (None, 'thrds: rm old copy of launch')


def test_a_failed_delete_stays_recorded_and_the_next_promote_finishes(drafted, ws, monkeypatch):
    posted, question = _retargeted(ws)
    request = ws._request

    def refuse_the_root(endpoint, data=None, method='POST', **kw):
        if endpoint == 'chat.delete' and data['ts'] == posted[0]:
            raise SlackApiError(endpoint, 'cant_delete_message')
        return request(endpoint, data, method, **kw)

    monkeypatch.setattr(ws, '_request', refuse_the_root)
    result = _run('promote', '-y', 'launch')
    assert _lines(result)[-4:] == [
        f'deleted 2 old message(s): {posted[2]}, {posted[1]}',
        f"  couldn't delete {PROD} {posted[0]}: cant_delete_message",
        '  still recorded: `slck promote launch` retries, `slck status` lists them',
        NO_DM,
    ]
    assert (_pointer().superseded, _git('log', '-1', '--format=%s')) == (
        [Superseded(channel=PROD, ts=posted[0])],
        f'thrds: move launch: {PROD} (top-level) → reply into {PROD} @ {question} (1 old message(s) not deleted)',
    )
    assert _lines(_run('status')) == [
        f'  01-launch.md: old copy in {PROD} (1 message(s), left by a move, not yet deleted): `slck rm {PROD} {posted[0]}` or `slck promote launch` deletes it',
    ]
    monkeypatch.setattr(ws, '_request', request)
    ws.calls.clear()
    plan = _lines(_run('promote', '-n', 'launch'))
    assert plan[-7:] == [
        '  ---',
        '  then delete what an earlier move left behind:',
        f'  DELETE {posted[0]} in {PROD}',
        '    -Draft OP',
        '  ---',
        "  ⚠ plan touches 1 existing message(s) (DELETE) — all must be this thread's own prior posts",
        '(dry run — nothing posted)',
    ]
    _run('promote', '-y', 'launch')
    assert (ws.writes(), _pointer().superseded) == ([('chat.delete', posted[0])], None)


def test_promote_plan_json_carries_the_move(drafted, ws):
    posted, question = _retargeted(ws)
    plan = plan_json(Path.cwd(), 'prod', 'launch', ws)
    assert (plan['notes'], plan['warnings'], plan['threads'][0]['ts'], plan['move']) == (
        [f'move launch: {PROD} (top-level) → reply into {PROD} @ {question}'],
        ["⚠ plan touches 3 existing message(s) (DELETE) — all must be this thread's own prior posts"],
        question,
        {
            'from': {'channel': PROD, 'thread_ts': None},
            'delete': [{'channel': PROD, 'ts': posted[i], 'index': i, 'prior': TEXTS[i]} for i in (2, 1, 0)],
        },
    )
    assert ws.writes() == []


# --- the posted copy's place, from state written before `posted_in` ---

URL = 'https://ex.slack.com/archives/D0DM/p1700000500000100'


@pytest.mark.parametrize('pointer, posted_in', [
    # Retargeted after posting: the permalink is a top-level message's, the target a reply into another one.
    (dict(ts='1700000500.000100', channel='D0DM', thread_ts='1700000400.000100', url=URL), ThreadTarget(channel='D0DM')),
    # Moved to another channel.
    (dict(ts='1700000500.000100', channel='C0NEW', url=URL), ThreadTarget(channel='D0DM')),
    # Consistent: a top-level thread, its root's permalink naming itself as the thread.
    (dict(ts='1700000500.000100', channel='D0DM', url=f'{URL}?thread_ts=1700000500.000100&cid=D0DM'), None),
    # Consistent: a reply into someone's thread.
    (dict(ts='1700000500.000100', channel='D0DM', thread_ts='1700000400.000100', url=f'{URL}?thread_ts=1700000400.000100&cid=D0DM'), None),
    # A legacy `ts` that recorded the thread's root (someone else's): its permalink says nothing about ours.
    (dict(ts='1700000400.000100', channel='D0DM', thread_ts='1700000400.000100', url='https://ex.slack.com/archives/D0DM/p1700000400000100'), None),
    # A permalink that isn't to this message.
    (dict(ts='1700000600.000100', channel='C0NEW', url=URL), None),
])
def test_a_pointer_retargeted_before_posted_in_existed_takes_its_place_from_its_permalink(pointer, posted_in):
    """Read from a reopened thread's state: a `posted` one can't have been retargeted."""
    p = ThreadEntry(state='draft', remotes={'prod': pointer}).remotes['prod']
    assert (p.posted_in, p.place) == (posted_in, posted_in or ThreadTarget(channel=p.channel, thread_ts=p.thread_ts))
    assert ThreadEntry(state='posted', remotes={'prod': pointer}).remotes['prod'].posted_in is None
