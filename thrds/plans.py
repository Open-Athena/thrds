"""What `push` and `promote` would do, for the version viewer (`specs/viewer-pending-changes.md`, phase 2).

`plan_json` computes the plan `slck push -n` or `slck promote -n SLUG` prints, through the same dry-run paths
(`SlackClient.sync_threads_staging` and `promote_thread`, ``dry_run=True``): read-only against Slack, and nothing on
disk changes (a chrome line in a file is read as a target, as `push -n` reads it, and not written back). Each needs a
Slack token in the server's environment, as the CLI does: without one, `PlansUnavailable`.
"""
from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Mapping
from pathlib import Path

from . import remotes
from .core import Action, ActionType
from .slack import SlackClient
from .state import ThreadTarget
from .threadfile import thread_files
from .tracking import PROD, STAGING


class PlansUnavailable(RuntimeError):
    """No Slack token where the viewer's server runs, so no plans."""


def default_client(env: Mapping[str, str] | None = None) -> SlackClient:
    """The CLI's client (`_make_slack_client`), from ``env``'s token (default: this process's environment), or
    `PlansUnavailable` without one."""
    from .cli import SLACK_TOKEN_ENV, SLACK_TOKEN_ENV_DEPRECATED, _make_slack_client
    env = os.environ if env is None else env
    if not (env.get(SLACK_TOKEN_ENV) or env.get(SLACK_TOKEN_ENV_DEPRECATED)):
        raise PlansUnavailable(f'no Slack token: plans need {SLACK_TOKEN_ENV} where the viewer runs')
    return _make_slack_client(env)


def _state(session_dir: Path):
    from .cli import _load_state, _require_per_thread
    state = _load_state(expected_platform='slack', root=session_dir)
    _require_per_thread(state)
    return state


def caps_json(session_dir: Path, client: SlackClient | None = None) -> dict:
    """What the page can ask a plan for: ``push``, the staging-role remotes; ``promote``, the threads with a target
    (recorded, or the session's ``prod_channel``), in file order. ``send``, the remotes the page may push to itself:
    with a ``client`` (the server allows sending), the default staging remote when it's that client's self-DM."""
    state = _state(session_dir)
    return {
        'push': [name for name, r in remotes.resolve(state).items() if r.role == STAGING],
        'promote': [f.slug for f in thread_files(session_dir) if state.target_for(f.slug) is not None],
        'send': [STAGING] if client is not None and sends_to_self_dm(state, client) else [],
    }


def sends_to_self_dm(state, client: SlackClient) -> bool:
    """Whether the session's default staging is ``client``'s own self-DM: the one place the page may push to
    (`specs/done/viewer-editing.md`, Phase 3), since only its owner sees it. A DM with someone else, adopted as staging,
    is not."""
    if state.staging_kind != 'dm' or state.staging_channel is None:
        return False
    try:
        return state.staging_channel == client.self_dm()
    except ValueError:  # a bot token: no self-DM
        return False


def plan_digest(plan: dict) -> str:
    """A plan's fingerprint: what it would send and delete, where. The page returns it with a push, and the server
    sends only if a fresh plan has the same one, so what goes out is what the user read."""
    keyed = {k: plan[k] for k in ('kind', 'remote', 'channel', 'threads', 'deleted')}
    return hashlib.sha256(json.dumps(keyed, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]


def _action(a: Action) -> dict:
    """One step: ``ts`` is the Slack message it acts on (none for a POST), ``content`` what would be sent, ``prior``
    what Slack has now (EDIT, DELETE); a REACT adds and removes reactions by name."""
    out: dict = {'type': a.type.value, 'index': a.index, 'ts': a.message_id, 'content': a.content, 'prior': a.prior_content}
    if a.type is ActionType.REACT:
        out |= {'add': list(a.add), 'remove': list(a.remove)}
    return out


def plan_json(session_dir: Path, remote: str, slug: str | None, client: SlackClient) -> dict:
    """The plan for ``remote``: a staging-role one plans `push` (every thread; no ``slug``), ``prod`` plans
    `promote SLUG`.

    ``threads``: per thread, its ``slug``, ``file``, the ``ts`` of its root there and its ``actions`` in order.
    ``deleted``: the threads a push would delete whole (their files are gone). ``warnings``: what the CLI would warn
    about or ask about first, verbatim (a push deleting from staging thrds didn't create; a promote touching messages
    already in Slack; why a promote that moves a thread would refuse, or what others did to its old copy). ``notes``:
    what else it prints (targets read from chrome lines; a promote's destination, or both places of a move).
    A promote plan's ``move``: what it deletes after posting (`specs/done/move-posted-thread.md`), or None.
    """
    from .cli import (
        _promote_draft,
        _promote_notes,
        _promote_warnings,
        _resolve_channel,
        _staging_deletes,
        _staging_setup,
        _targeted_lines,
    )
    from click import UsageError
    state = _state(session_dir)
    rmts = remotes.resolve(state)
    if remote not in rmts:
        raise UsageError(f"unknown remote {remote!r}; this session has: {', '.join(rmts)}.")
    if rmts[remote].role == STAGING:
        if slug is not None:
            raise UsageError(f'a push to {remote} plans every thread: no slug')
        threads, frontmatter, names, rmt, targeted = _staging_setup(state, client, session_dir, remote, dry_run=True)
        result = client.sync_threads_staging(
            threads, state, dry_run=True, filenames=names, remote=rmt, frontmatter_by_slug=frontmatter,
        )
        own_staging = state.staging_kind is None or rmt.name != STAGING
        return {
            'kind': 'push',
            'remote': rmt.name,
            'channel': result.channel,
            'threads': [
                {'slug': s, 'file': names.get(s), 'ts': ts, 'actions': [_action(a) for a in result.thread_results[s].actions]}
                for s, ts in result.thread_ts_by_slug.items()
            ],
            'deleted': [
                {'slug': s, 'ts': state.threads[s].remotes[rmt.name].ts}
                for s in result.deleted_slugs
            ],
            'warnings': [] if own_staging else _staging_deletes(result, state, names),
            'notes': _targeted_lines(targeted),
        }
    if remote != PROD:
        raise UsageError(f'remote {remote!r} is prod-role, but not `prod`: `promote` posts to `prod`')
    if slug is None:
        raise UsageError('a promote plan is per thread: pass its slug')
    tf, parsed, target = _promote_draft(state, slug, session_dir)
    target = ThreadTarget(channel=_resolve_channel(client, target.channel), thread_ts=target.thread_ts)
    entry = state.thread(slug)
    move = client.plan_move(slug, state, target)
    plan = client.promote_thread(slug, parsed.thread, target, state, dry_run=True, frontmatter=parsed.frontmatter)
    moving = move is not None and move.frm is not None
    return {
        'kind': 'promote',
        'remote': PROD,
        'channel': target.channel,
        'threads': [{
            'slug': slug, 'file': tf.name, 'ts': target.thread_ts or (None if moving else entry.posted_ts),
            'actions': [_action(a) for a in plan.actions],
        }],
        'deleted': [],
        'warnings': [*(move.refusals() if move is not None else []), *_promote_warnings(plan, move)],
        'notes': _promote_notes(slug, entry, target, move),
        'move': None if move is None else {
            'from': None if move.frm is None else {'channel': move.frm.channel, 'thread_ts': move.frm.thread_ts},
            'delete': [{'channel': m.channel, 'ts': m.ts, 'index': m.index, 'prior': m.text} for m in move.deletes],
        },
    }
