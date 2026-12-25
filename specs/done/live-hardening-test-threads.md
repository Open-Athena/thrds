# Harden self-DM staging and rich-text lists on throwaway threads

## Why

The first real use of `specs/done/self-dm-staging.md` and `specs/done/slack-rich-text-lists.md` hit two bugs that the unit tests and live probes had missed. The draft was a 4-message thread with a table and nested lists, staged in the author's self-DM and adopted with `adopt -s`. The viewer also blanks when you switch revisions (`specs/done/version-viewer-views.md`). The author doesn't want real drafts to be the test bed, and the real draft waits to be promoted until these checks pass. So iterate on throwaway threads until the whole flow is boring.

## Status

- The changes below are reviewed and committed (`eedc0be`, `ded5a71`); full suite 1975 passed.
- **Done** (2026-12-21): every scenario passed live. 4 found two bugs and 7 was one; all three are fixed, with tests. Cleanup (8) is done.
- The viewer crash is fixed (`specs/done/version-viewer-views.md`).

## Committed on `py` (were uncommitted)

The session that found the bugs made these changes. The full suite passed (1973) before `-H` was added; the viewer tests pass (17) after.

- **A list sent as mrkdwn text is re-sent once**:
  - `Message.reshape` (`core.py`): `sync` edits such a message even when its content matches.
  - It's set by `SlackClient._stale_list` and `_has_list_block` (`slack.py`).
  - Why it's needed: a message sent before lists went out as `rich_text` reads back as the same Markdown. So `push` saw no change, and the message kept its literal `- ` items.
- **A list that opens indented keeps its depth** (`richblocks._list_run`):
  - The case: a list item after a table, nested under the item before the table.
  - Before, it went out at level 0. `promote` would have posted it flattened.
- **`push` lists its actions** (`cli._print_sync_summary`), e.g. `edit [1]`, also with `-n`.
- **`slck versions -H/--host`**, and `versions_cli.err` made a plain function.
- **Tests**:
  - `test_slack_rich_lists.py`: the reshape cases, and a nested note after a table.
  - `test_richblocks.py`: the `starts-nested` and `starts-two-deep` identities.
  - `test_self_dm_staging.py`: the push summary lines.
  - `test_versions_view.py`: the host option.
- **Spec**: Status bullets in `specs/done/slack-rich-text-lists.md`.

## Scenarios to run live

Use a fresh throwaway thread for each, in the self-DM (or a PEC for promote targets). After every `push`:

- run `slck diff` and confirm it's clean;
- run `slck thread -j` and check the block shapes;
- CIC the thread in Slack.

1. **Adopt a hand-drafted thread.**
   - Draft it in Slack's composer: paragraphs, bullets 2–3 deep, a numbered list.
   - Adopt it with `init -f <link>`, and again with `adopt -s`.
   - `diff` should be clean right after adopting: read-back round-trips.
   - **Passed** (2026-12-21) with `init -f` on a 3-message thread typed by hand (plain text and a custom emoji): `diff` clean, `push -n` plans nothing.
2. **Local edits, then push.**
   - Add nested items.
   - Add a table between list items, followed by an indented item that continues the list. This is the case that broke.
   - Expect `rich_text_list` blocks at the right `indent`, and no `- ` text.
   - **Passed** (2026-12-21) as the staging push of scenario 5's thread, which has all three shapes: `post [0..2]`, the note after the table at `indent: 1`, no `- ` text, `diff` clean.
3. **Old-shape lists.** Push a message with `rich_lists` off, then push again with it on.
   - Expect exactly one `edit`.
   - A third push should do nothing.
   - **Passed** (2026-12-21): a 2-message thread whose reply holds a nested list. `THRDS_RICH_LISTS=0 push` → `post [0]`, `post [1]`; `push` → `edit [1]` only; `push` again → no actions; `diff` clean. The reply then holds `rich_text_list`s at indents 0, 1, 0.
4. **Hand edits in Slack.**
   - Edit a message in Slack, then `pull`: it arrives.
   - Then make a local edit to another message and `push`: the hand edit survives.
   - Run 2026-12-21: a reply edited by hand to add a bullet with bold, a nested bullet with italics and a custom emoji. `pull` brought it back as nested Markdown (emoji downloaded).
   - **Bug, fixed**: that `pull` also adopted a different thread in the same self-DM, a real draft whose OP carries a chrome line, as a new file. `adopt_new_staging_threads` adopted any of the user's top-level staging messages with a chrome line, which is right in a channel thrds created and wrong in a self-DM every `-s dm` session shares. The entry also lacked the `adopted` mark, so `archive` would have deleted that thread. Auto-adopt now runs only when thrds created staging (`staging_kind` unset); tests `test_adopt_skips_staging_thrds_didnt_create`, `test_pull_leaves_another_sessions_thread_alone` (chrome before and after `promote`). The scratch session was deleted; nothing changed in Slack.
   - **Bug, fixed**: right after that `pull` (and right after `init -f`), `push -n` planned `edit [1]` for the hand-edited reply. The composer had left a trailing space after the emoji ending the last item; read-back kept it, while a thread file's message bodies are stripped, so they never matched and every `push` would re-edit the message. `_message_markdown` now strips the body too. Test: `test_push_after_adopting_a_composer_list_plans_nothing` (the composer's block shape, sanitized).
   - **Passed** after the fix: `push -n` planned nothing; a local edit to reply 2 then pushed as `edit [2]` only; reply 1's blocks were unchanged (the composer's, with `border: 0`); `push -n` and `diff` clean afterwards.
5. **Promote to a throwaway PEC.**
   - The promoted blocks equal staging's, ignoring `ts`s.
   - Staging is untouched.
   - After a local edit, a re-promote makes scoped edits only.
   - **Passed** (2026-12-21), promoting to a second thread in the self-DM (`promote -c <self-DM>`) rather than a PEC, which exercises the same path without creating a channel. The thread had the real draft's shapes: prose OP; a reply with a list with an indented sub-item, a table between items, a note continuing nested after the table, then a top-level item; a prose reply with bold, code and a link.
     - Staging push: `post [0..2]`, `diff` clean; the post-table note at `indent: 1`.
     - Promoted blocks equal staging's for all 3 messages, ignoring `ts` and `block_id` (Slack regenerates `block_id`s of messages sent without blocks on every read); `text` equal too.
     - Staging was untouched by the promote itself. The next push gave the staging OP its posted chrome (`→ <channel> · posted`, a finalized `section` + `context`), by design.
     - Local edit to reply 1, push (`edit [1]`), re-promote: plan `SKIP [0]`, `EDIT [1]`, `SKIP [2]`; afterwards only prod's reply 1 has `edited`; blocks equal again; `diff` clean.
     - CIC (DOM): both threads draw `p-rich_text_list` lists at the expected `data-indent`, one table, no literal `- ` lines.
     - Cosmetic: re-promote prints "→ new thread in <channel>" for a thread it syncs in place (the next line says so).
6. **`archive` keeps an adopted thread.** It must not delete messages the author typed by hand.
   - **Passed** (2026-12-21): a fresh session `init -G -f <link>` on the thread scenario 5 promoted (so its messages predate the session, as hand-typed ones would; `archive` goes by the `adopted` mark, not by who typed them). `diff` was clean right after adopting. `archive -f` printed "keeping adopt6: adopted from before the session (`-a` deletes it too)" and "nothing to delete"; all 3 messages remain.
7. **Fixed bug**: `push` refused after a thread's file was deleted; `push -f` worked around it.
   - Cause: `remotes.observe` named a thread with no local file `<slug>.md`, while the base had it as `NN-slug.md`, so the gate read the rename as a change in Slack. It now takes the name from the remote's tracking ref (then its base ref). Test: `test_push_asks_before_deleting_a_thread_whose_file_is_gone`, now without `-f`.
   - Live (2026-12-21): with a probe thread's file removed, `push` (no `-f`) listed the thread and asked; `n` pushed nothing, `y` deleted it.
   - Found alongside: `slck thread` on a deleted thread printed a traceback (`thread_not_found`); it's now `Error: no message at <ts> in <channel>`, as `-m` already said (`test_thread_not_found_is_a_usage_error`).
8. **Cleanup**: delete the earlier probes from the self-DM: 4 list probes and a 3-message probe thread.
   - **Done** (2026-12-21), with the author's OK: `archive -a -f -y` in each throwaway session deleted its threads (the probe thread, both copies of scenario 5's thread, and the author's hand-typed thread from 1 and 4; 12 messages), each previewed first; `probe.py clean` deleted the 4 list probes. The self-DM has nothing left from these runs.

Once these pass by hand, `slck demo` (`specs/done/live-e2e-demo.md`) could script them.

## Scopes

The author's token has no `im:write`. `self_dm()` falls back to paging the DM list with `im:read`, which takes a few seconds. None of these checks needed it. With `im:write` added to the app manifest (at the next reinstall), the self-DM resolves in one call.

## Done when

- Every scenario passes live.
- `diff` is clean after each push.
- The viewer steps through the throwaway sessions' revisions without blanking.
