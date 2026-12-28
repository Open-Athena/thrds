# `promote` moves a posted thread whose target changed

## Status

Done (2026-12-27): requirements 1–6 and the three smaller fixes, as below.

- **State:** `RemotePointer` gained `posted_in` (where `ts` / `msg_ts` are, set only while that isn't the target) and `superseded` (old messages a move left behind: `{channel, ts}`, plus `kept: true` for `-k`). `ThreadEntry.target`'s setter pins `posted_in` the first time a posted thread is aimed elsewhere, and clears it when aimed back. `record_posted` (promote, adopt) writes the place, the ids and the permalink together. `RemotePointer.place` is where the messages are; the prod reader (`pull_thread_states`) still reads `channel` / `thread_ts`, which only a reopened thread (never read there) can have moved away from.
- **Migration:** a thread that isn't `posted` takes `posted_in` from its permalink when they disagree (`RemotePointer.place_from_url`; `chrome.place_from_permalink`). Two guards came up: Slack's permalink to a root that has replies carries `?thread_ts=<itself>` (that's top-level), and a legacy `ts` equal to `thread_ts` recorded someone else's root. A scan of the 42 posted pointers in local sessions found exactly one disagreement, the motivating one. The migration is limited to non-`posted` threads because only a reopened thread can have been retargeted, and a permalink missing `?thread_ts=` for a reply (as the test fake's did) would otherwise plan to move a thread that hasn't moved.
- **Plan:** `SlackClient.plan_move` reads each old message where it is (`MovePlan`, `OldMessage` in `thrds/moves.py`). `promote` prints `move <slug>: <old place> → <target>` in place of its `promote …` line, the POSTs at the target (append-only: `only_ts` is empty, and the sync goes to `target.thread_ts`, never to the old root), then `then delete the old copy from <channel>:` with each DELETE, last message first. `_destructive_warning` counts those DELETEs. The viewer's `/api/plan` carries it too: the move line in `notes`, refusals and warnings in `warnings`, and a `move` key.
- **Checks:** a root with replies that aren't being deleted with it refuses (`-o`/`--orphan` overrides); a message this token didn't write refuses (`-k` moves anyway, keeping it); others' reactions warn; a message already gone is noted and skipped. `-f` keeps its existing meaning (overwrite a prod hand-edit), so orphaning got its own flag.
- **Order:** `promote_thread` posts, records the new place and ids, and records the old ones as superseded; the CLI saves, then `delete_old` deletes them (a deleted or already-gone one leaves the record; one Slack refuses stays, reported, and the next `promote` retries it), and saves again. The commit subject is `thrds: move <slug>: <old place> → <target>`, with `(old copy kept)` or `(N old message(s) not deleted)` when so.
- **`-k`/`--keep-old`:** records the old copy as `kept`; later promotes leave it alone, `status` lists it with the `slck rm` that deletes it, and `slck rm` run in the session drops the record of what it deleted.
- **`status`:** a stderr note per thread for a pending move (both places) and for an old copy still recorded (to delete, or kept). The five stdout columns are unchanged. `retarget` also says when a posted copy stays behind.
- **`watch`:** no extra gate. A 🟢 only arms the promote; posting waits for a `y` at the watcher's prompt, which shows the same move plan, deletes included, and the same refusals. That `y` is the confirmation for deleting as for posting.
- **Smaller fixes:** `adopt -c -t TS` records `msg_ts: [TS]`. The version log names the thread a target replies into, `#general (reply to <ts>)` (`ts` 627e24b); showing moves there is left for later. `migrate` names a doc that's only a preamble (a single-thread draft) for the session (`01-<session slug>.md`) instead of `00-preamble.md`, and `migrate -s SLUG` names the preamble's thread.
- **Live check (2026-12-27), in the token owner's self-DM:** a hand draft adopted as a session (`init -f`), promoted there as a new thread, then reopened and retargeted into another message there: `status` noted the pending move, `promote -n` planned 3 POSTs into that message's thread and 3 DELETEs, and `promote -y` posted them, recorded the new ids with no `posted_in` left, deleted the old copy last message first, and committed `thrds: move …`. Slack then had the replies under that message and no old root. The scratch messages were deleted afterwards. In the motivating session, its pointer now reads as posted top-level in the DM, aimed at a reply into the colleague's message, and `promote -n` plans 3 POSTs into that thread and the DELETE of the hand-sent message, with nothing refused; it was not run for real.
- **Tests:** `tests/test_move_posted_thread.py` (each shape, each refusal and warning, `-k` and `rm`, a failed delete and the retry, `status`, the plan JSON, the migration), `tests/test_migrate.py` (`-s`), `ts` `tests/versions/spec.test.ts` (the label). The test workspace's permalinks now name a reply's thread, as Slack's do.

## Context

Motivating case, 2026-12-27, a session in another project (thread `board-answer`):

- A colleague asked a question in a DM (`D0DM`, their message `1700000400.000100`). Ryan answered it by hand with a top-level DM message (`1700000500.000100`), then decided it should have been three replies in the colleague's thread instead.
- In thrds, that's: `slck adopt -c D0DM -t 1700000500.000100 board-answer` (record the hand-sent message), `slck reopen board-answer`, `slck retarget board-answer <link to their message>`, then split the file into three `+++` messages.
- `slck promote -n board-answer` then planned three POSTs into the colleague's thread and nothing else. A real promote would have posted them and overwritten `ts` / `msg_ts` / `url` with the new replies. The old top-level message would have stayed in the DM, and state would no longer have known about it. Removing it would have taken a hand-run `slck rm D0DM 1700000500.000100`.

Ryan wants thrds to model this move, an OP plus replies becoming replies on someone else's message (or the reverse), as a first-class operation. Whether to move that particular message at all, given that the colleague may already have read it, is Ryan's call, not something for this spec to decide.

### Root cause: the target and the posted record shared one pointer

`ThreadEntry.target` read and wrote `channel` / `thread_ts` on the `remotes.prod` `RemotePointer`, the same pointer whose `ts` / `msg_ts` / `url` record what was posted (`thrds/state.py`, `ThreadEntry.target` setter). `retarget` therefore rewrote the location of messages that hadn't moved. That session's `thrds.yml` after the retarget:

```yaml
board-answer:
  state: draft
  remotes:
    prod:
      ts: '1700000500.000100'           # the hand-sent top-level message…
      channel: D0DM
      thread_ts: '1700000400.000100'    # …which is not in this thread: this is the *target*
      url: https://example.slack.com/archives/D0DM/p1700000500000100
```

Nothing in state said the posted message was top-level any more, except its `url`: a permalink without `?thread_ts=` is a top-level message. `promote_thread` then scoped its reconcile (`only_ts = {posted_ts}`) to a thread the message was never in, found nothing there, and appended.

Retargeting a posted thread from channel A to channel B had the same problem.

## Requirements

1. **Keep "where it is" separate from "where it's going."** After any `retarget`, state must still record the channel, and the thread if it's a reply, of every message in the pointer's `ts` / `msg_ts`, so that `promote` can see they differ from the target. The implementer picks the shape, for example a location on the pointer that only `promote` / `adopt` write, kept apart from the target that `retarget` writes. It must fit `specs/remotes-model.md`: a pointer is the thread's footprint at a remote.
   - **Migration:** an existing pointer whose `channel` / `thread_ts` disagree with its `url` was retargeted after posting. Take the posted location from the `url`: the channel comes from the path, and `thread_ts` from the query string, where no `thread_ts` means top-level. The motivating session is such a pointer.
2. **`promote` plans a move when the posted location ≠ the target.** It POSTs at the target as today, then DELETEs this thread's messages at the old location (`msg_ts`, or `ts` when `msg_ts` is absent). Every shape takes the same path: top-level to replies (the motivating case), replies to top-level, channel A to channel B, thread X to thread Y, and `promote -c` / `-t` overrides.
   - The plan names both locations, e.g. `move board-answer: D0DM (top-level) → reply into D0DM @ 1700000400.000100`, followed by the POST and DELETE actions.
   - `_destructive_warning` counts the DELETEs, so the existing confirm gates them.
   - The reconcile whitelist (`only_ts`) is scoped to messages at the target. The old location's ids must never be treated as candidates to edit in the new thread.
3. **Post first, then delete.**
   - Record the new location and ids once the POSTs land, then delete the old messages.
   - If a delete fails, keep the undeleted ids in state, for example as `superseded: [{channel, ts}]`, report them, and let a re-run of `promote` (or `slck rm`) finish the job.
   - Never delete before the new posts exist.
4. **Check the old messages before deleting, and show the results in the plan:**
   - **Others' replies under an old root:** deleting the root orphans them, the case `SlackClient.delete` already refuses with `OrphanedRepliesError`. Refuse by default; a flag overrides.
   - **Reactions from others:** warn. They are a sign the message was seen.
   - **Can this token delete it?** A message Ryan sent by hand can only be deleted with his user token (see `SlackClient.is_ours`). Report any message the token can't delete, and refuse the move unless `--keep-old` is set.
   - Slack doesn't say whether the other person has *read* a message. Say so in the docs: the plan can't detect it, so it doesn't try.
5. **`--keep-old`:** post at the new target and leave the old messages in place, recorded as superseded rather than forgotten, so a later `promote` or `slck rm` can still find them.
6. **`status` shows a pending move.** It names a thread whose posted location differs from its target and gives both locations.

### Smaller fixes in the same area

- **`adopt -c … -t TS` should also record `msg_ts: [TS]`.** It recorded only `ts`, so the next promote derived its whitelist from `posted_ts` rather than reading it from an explicit list.
- **The version log's target label** showed `D0DM → D0DM (reply)` for this retarget, which doesn't say which thread is replied into. The label is built in the vendored `ts` engine, so the fix belongs in the `ts` repo and gets re-vendored here. It should name the thread (its ts or a link), so that a retarget within one channel can be read from the log. Once requirement 1 exists, the log could also show moves.
- **`migrate` on a slugless draft** produced `00-preamble.md` / `preamble:`, which Ryan renamed by hand (`git mv` plus an edit to `thrds.yml`). A single-thread draft would be better served by `migrate -s SLUG`, or by prompting for a slug, than by "preamble".

## Implementation Notes

- **Code:**
  - `thrds/state.py`: `RemotePointer`, and `ThreadEntry.target` / `posted_*`, where the target and the posted record were conflated.
  - `thrds/cli.py`: `_retarget`, `_promote`, `_destructive_warning`, `slack_rm`, and `_gate_promote` / `_verify_promote`. The verify must expect the old location's messages to disappear.
  - `thrds/slack.py`: `promote_thread`, `SlackClient.delete`, and `is_ours`.
- **`watch`:** `@thrds retarget` followed by a 🟢 promotes through the same path (`thrds/watch_cli.py`), so a move started from Slack gets the same plan and the same checks. Decide whether a move that would delete messages needs more than a 🟢. It probably should, since the only confirmation a 🟢 gives is for posting.
- **Related specs:** `specs/done/promote-shared-thread-safety.md` (what gets approved is the plan, not the prose; promotes into shared threads are append-only) and `specs/remotes-model.md` (per-remote pointers; per-target prod refs are an open item there, and a move is two different targets in one promote).

## Acceptance Criteria

- TFFP:
  - **Fails before the fix:** a test with a posted top-level thread that is retargeted into another message's thread asserts that `promote -n`'s plan contains, exactly, the POSTs at the target and the DELETE of the old root. Assert equality on the parsed plan, not a substring.
  - **Passes after the fix:** after the promote, state holds only the new ids and their location, the old message is deleted, and the commit message or log records the move.
- Tests for each refusal or warning in requirement 4 (others' replies, others' reactions, a message the token can't delete), and for `--keep-old`.
- `retarget` on a posted thread followed by `status` shows the pending move. The state file still says where the posted messages are.
- The migration in requirement 1 turns the motivating session's pointer, shown above, into "posted top-level in D0DM, target = reply into 1700000400.000100".
- Live check in the self-DM staging channel or a test channel, never in someone else's DM. Then `slck promote -n board-answer` in the motivating session shows the move plan: POST ×3 into the colleague's thread and DELETE `1700000500.000100`. **Don't run it for real.** That posts to and deletes from the colleague's DM, which is Ryan's call.
