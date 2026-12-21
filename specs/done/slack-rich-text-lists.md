# Slack: send Markdown lists as real bullets (`rich_text` lists)

## Status

Done (2026-12-21): implemented, unit-tested, and checked live (below), including the composer's own JSON.

- `thrds/richblocks.py` turns a prose segment into one `rich_text` block: list runs → `rich_text_list` siblings (`indent`, `style`, `offset`), `>` quotes → `rich_text_quote`, fences → `rich_text_preformatted` (with `language`, as Slack's own `markdown` translation stores it), paragraphs → `rich_text_section`. Inline Markdown goes through `tableblock.inline_elements` (new `br=False`: `<br>` stays text in prose).
  - Nesting: 2 or more columns past the enclosing item's marker nests a level, so 2- and 4-space docs both work.
  - Ordered numbering follows Markdown: a list starts at its first item's number and keeps counting past a nested list (`offset` on the continuation), so `1. 1. 1.` sends as 1, 2, 3.
  - A top-level item with the other kind of marker after a blank line starts a new list (as in CommonMark), so the blank line between a bullet list and an ordered one survives.
  - An ordered item interrupts a paragraph only when numbered 1, so a wrapped `2024. was …` line stays text.
  - Checklists aren't sent as `checklist` lists: `- [ ] x` goes as an item whose text is `[ ] x`, which round-trips exactly.
- `SlackClient` (`rich_lists`, default from `THRDS_RICH_LISTS`, on): a body with a list anywhere in its prose sends every prose segment as `rich_text` (`_lift_tables` became `_lift_blocks`); tables and images stay `table` / `image` blocks; `text` stays today's mrkdwn. Raw clients and messages without lists are unchanged.
  - A draft's chrome line is a `section` block after the `rich_text` (as after a closing table), and `_block_by_block` now reads a message with `rich_text` beside a `section` block by block, skipping the section. A finalized thread's chrome stays a `context` block.
  - `canonical()` for a body with a list is the round trip through its blocks (`richblocks.canonical`, tables through `canonical_table`), so `sync` converges on other spellings in one push.
- Read-back changes in `thrds/richtext.py`, needed for an exact round trip:
  - A quote keeps its inline styles (it rendered leaves without emphasis, so `> **b**` read back as `> b`).
  - A section of two or more newlines alone, between a list or quote and the next list, quote or fence, reads as a blank line. Slack's own break there is a lone `\n`, which still adds nothing, so foreign messages read back as before.
- Markdown → blocks → Markdown is the identity on the local dialect (`- ` items, 4 spaces per level, numbers in sequence, blank lines between blocks, fence languages). Other spellings converge in one step: `*` / `+` markers, 2-space nesting, loose lists, `1.`-only numbering, `~~~` fences, `_italic_`, `:shortcode:` emoji (read back as the character). Backslash escapes read back unescaped.
- Messages already sent in the old shape get re-sent. A list sent as mrkdwn (before `rich_lists`, or by hand without the composer's lists) reads back as the same Markdown as a `rich_text` one, so `sync` saw it as unchanged and Slack kept showing hyphens. `SlackClient.list_messages` now sets `Message.reshape` on a message whose Markdown `post` / `edit` would send with lists but which holds no `rich_text_list`, and `core.sync` edits it even though the content matches. It's one edit per message (after it the message holds a `rich_text_list`); raw clients and `rich_lists=False` never reshape. Found on a self-DM draft adopted with `adopt -s`: one reply, edited by a pre-lists thrds, stayed hyphenated on every push. Tests: `test_sync_reshapes_a_list_sent_as_mrkdwn`, `…_as_sections_beside_a_table`, `test_sync_keeps_a_mrkdwn_list_with_the_switch_off`.
- A list that opens indented keeps its depth. Prose after a table can start with an item nested under one before it (`    - note` after the table, `- next` after that), as the composer stores it (`indent: 1`). `_list_run` took the first item's column as the base, so the note went out top-level, read-back disagreed with the file, and `diff` showed the thread as changed locally forever. With no item above it, depth now counts from column 0, one level per 4 columns (2 or 3 columns is one level). Found on the same draft; tests: `starts-nested` / `starts-two-deep` identities, `test_a_list_starting_indented_keeps_its_depth`, `test_nested_note_after_a_table_stays_nested`.
- `push` (and `push -n`) lists each thread's non-skip actions under its ts (`    edit [1]`, `    post [3]`), so a dry run says what a push would do (`test_push_dry_run_lists_what_it_would_change`).
- Linked summaries (`SlackClient._bullet`) are Markdown now, `- **[title](url)** — summary`, so they get real bullets; the mrkdwn fallback is unchanged in effect (`*<url|title>*`).
- `rewrite`'s `substitute` keeps (substitutes) `rich_text` blocks that hold a `rich_text_list`, rather than dropping them for Slack to re-derive from `text`, which flattened lists to hyphens (the bug observed below).
- TS (`ts` `3f93f0b`, vendored): `plan-view`'s `RichText` honors `indent` (margin, bullets `disc` / `circle` / `square` by depth) and `offset` (`<ol start>`). The version viewer draws an `item`'s marker as `•` / `◦` / `▪` by its nesting `level` (new in `thrds.versions`' block diff, `[before, after]` when it changed; a level change is an edit) or its number, with a hanging indent. Checked in Chrome on a demo session. `Mrkdwn` still shows `- ` literally, which is right: text without blocks (raw, or `rich_lists` off) shows that way in Slack.
- Downstream: disky's `nominal.py` posts `- ` lists through `SlackClient.post`; those now go out as `rich_text` (real bullets) once it bumps thrds, which changes its wire payloads. `rich_lists=False` keeps the old shape.
- Tests: `tests/test_richblocks.py` (identity and convergence by shape, exact elements for nesting / quote / fence, `has_list`), `tests/test_slack_rich_lists.py` (post / edit payloads, read-back, chrome, the switch, `canonical`, `sync` convergence, the linked bullet), `tests/test_versions.py::test_item_levels`, `tests/test_rewrite.py::test_substitute_keeps_rich_text_with_a_list`, and TS tests for both renderers.

Live probe (2026-12-21, in a self-DM; records in `tests/fixtures/slack-rich-lists/`, written by its `probe.py` with workspace ids scrubbed):
- Slack stores the blocks as sent, adding only `indent: 0` on top-level lists, `unicode` on emoji and `block_id`s on table cells; `language` and `offset` are kept. Read-back equals `canonical()` for every probe (for `l01` that's `:tada:` coming back as 🎉).
- The web client draws them as its own lists (`p-rich_text_list`, the composer's markup), nested by `data-indent`. It folds sibling lists into one nested tree, so an ordered list continued after a nested one counts on (3) whether it was sent with `offset` (`l01`) or without (`l04`): `offset` doesn't double the count. A list starting at 3 (`l02`) renders as `<ol start=3>`.
- A message whose only block is `rich_text` (`l03`) still has Edit message in its menu.

The composer's own JSON for a nested list is `c01-composer-nested.json`, from a reply typed and edited by hand during `specs/done/live-hardening-test-threads.md` (written from a saved read rather than `probe.py capture`, since the thread was deleted afterwards; the custom emoji renamed `custom`). `test_composer_nested_list_round_trips` pins it: read-back gives the file's Markdown, and thrds sends the same blocks except that the composer spells out `indent: 0` and `border: 0`, and left a trailing space after the emoji (read-back strips it, since a file can't hold it). Not checked: how the mobile clients number a continued list.

## Problem

thrds sends a message body as `section` mrkdwn. Markdown list items go out as `- item` text, and `thrds/mrkdwn.py` says "Slack renders `-` bullets fine as-is". It doesn't: Slack shows a literal hyphen. Nested items show as indented hyphens. Real bullets (`•`, then `◦` for nested items) come only from `rich_text_list` blocks, which is what Slack's composer produces.

Observed 2026-12-20: a reply drafted in the composer (real, nested bullets) was edited through `SlackClient.edit(..., raw=False)`. It read back byte-identical as Markdown, but now rendered as hyphens. The untouched replies in the same thread still showed bullets. Anything `promote`d has the same look, so a hand-drafted post loses its formatting when thrds posts it.

## Proposal

Send list items as `rich_text` blocks, the reverse of `thrds/richtext.py`'s ingest:
- A message containing a list goes out as `rich_text` blocks. Inline styles (bold, italic, strike, code), links, emoji and mentions in the same message become the matching leaf elements.
- Tables stay `table` blocks, and images stay `image` blocks, interleaved in order as today.
- Nested lists follow ingest's rule (`specs/done/rich-text-ingest.md`): a nested list is a sibling `rich_text_list` with `indent: n`, not a child. Ordered lists use `style: ordered`, with `offset` when they don't start at 1.
- Paragraphs and quotes next to lists become `rich_text_section` and `rich_text_quote` in the same block, so a message doesn't flip between section and rich_text halfway through.
- The `text` fallback (for notifications) keeps today's mrkdwn rendering.
- Read-back already renders `rich_text` lists to Markdown, so content stays diff-clean. The goal is that Markdown → blocks → Markdown is the identity for every list shape.

Alternative considered: Slack's `markdown` block renders standard Markdown, lists included. It's simpler to emit, but Slack translates it into `rich_text` on its side, with limits and choices thrds doesn't control (the tables spec chose `table` blocks over it for the same reason). Building `rich_text` ourselves keeps the round trip exact.

Keep a switch, default on, to fall back to today's mrkdwn sections, in case a client or limit misbehaves.

The TS renderer (`plan-view`'s `Mrkdwn`/`SlackMessage`, used by `slck versions` and `rewrite review`) shows list items with literal hyphens too. Render them as `•` / `◦` bullets with Slack's indentation, so the viewer matches what Slack will show.

## Tests

- Unit: round-trip, Markdown → blocks → read-back Markdown, exactly equal, for flat, nested (2–3 levels), ordered (with offset), mixed bullet/ordered, items with bold/links/emoji/code, a list right before and right after a table, and a list inside a message that also has a chrome line.
- Exact block JSON for one nested case, compared against what the composer produces (capture one from a real pasted message as the fixture).
- Live probe in a self-DM: post and edit a message with nested lists and a table, confirm it shows bullets, and read it back identical.
