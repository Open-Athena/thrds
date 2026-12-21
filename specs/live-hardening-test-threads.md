# Harden self-DM staging and rich-text lists on throwaway threads

## Why

The first real use of `specs/self-dm-staging.md` and `specs/slack-rich-text-lists.md` hit two bugs that the unit tests and live probes had missed. The draft was a 4-message thread with a table and nested lists, staged in the author's self-DM and adopted with `adopt -s`. The viewer also blanks when you switch revisions (`specs/version-viewer-views.md`). The author doesn't want real drafts to be the test bed, and the real draft waits to be promoted until these checks pass. So iterate on throwaway threads until the whole flow is boring.

## Uncommitted on `py`: review, then commit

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
- **Spec**: Status bullets in `specs/slack-rich-text-lists.md`.

## Scenarios to run live

Use a fresh throwaway thread for each, in the self-DM (or a PEC for promote targets). After every `push`:

- run `slck diff` and confirm it's clean;
- run `slck thread -j` and check the block shapes;
- CIC the thread in Slack.

1. **Adopt a hand-drafted thread.**
   - Draft it in Slack's composer: paragraphs, bullets 2–3 deep, a numbered list.
   - Adopt it with `init -f <link>`, and again with `adopt -s`.
   - `diff` should be clean right after adopting: read-back round-trips.
2. **Local edits, then push.**
   - Add nested items.
   - Add a table between list items, followed by an indented item that continues the list. This is the case that broke.
   - Expect `rich_text_list` blocks at the right `indent`, and no `- ` text.
3. **Old-shape lists.** Push a message with `rich_lists` off, then push again with it on.
   - Expect exactly one `edit`.
   - A third push should do nothing.
4. **Hand edits in Slack.**
   - Edit a message in Slack, then `pull`: it arrives.
   - Then make a local edit to another message and `push`: the hand edit survives.
5. **Promote to a throwaway PEC.**
   - The promoted blocks equal staging's, ignoring `ts`s.
   - Staging is untouched.
   - After a local edit, a re-promote makes scoped edits only.
6. **`archive` keeps an adopted thread.** It must not delete messages the author typed by hand.
7. **Known bug**: `push` refuses after a thread's file is deleted. `push -f` works around it.
8. **Cleanup**: delete the earlier probes from the self-DM: 4 list probes and a 3-message probe thread.

Once these pass by hand, `slck demo` (`specs/live-e2e-demo.md`) could script them.

## Scopes

The author's token has no `im:write`. `self_dm()` falls back to paging the DM list with `im:read`, which takes a few seconds. If these runs create many self-DM sessions, ask the author to add `im:write` to the app manifest and reinstall: the self-DM then resolves in one call.

## Done when

- Every scenario passes live.
- `diff` is clean after each push.
- The viewer steps through the throwaway sessions' revisions without blanking.
