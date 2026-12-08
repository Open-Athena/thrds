# Native Slack tables

## Motivation

Slack renders real tables in messages now, two ways ([table block], [markdown block]):

- **`table` block**: Block Kit's structured table. Rows of cells (`raw_text`, `raw_number` or `rich_text`), optional per-column `column_settings` (`align`: left / center / right; `is_wrapped`). Limits: 100 rows, 20 cells per row, 10,000 characters across all table cells in a message.
- **`markdown` block**: takes standard Markdown, GFM pipe tables included. All `markdown` blocks in a payload share 12,000 characters; Slack ignores their `block_id`, and "passing a single block may result in multiple blocks after translation".

An agent-posted meeting follow-up in OA Slack (2026-12-07) showed one: a 7×3 table between two paragraphs, with a horizontal scrollbar for its wide first column.

thrds docs are Markdown, and agents write tables in them naturally. thrds sends them as literal pipe lines, because `to_slack` passes them through:

```python
>>> to_slack("Intro **bold**:\n\n| Work | Owner |\n| --- | --- |\n| Do *x* | Amy |\n\nAfter.")
'Intro *bold*:\n\n| Work | Owner |\n| --- | --- |\n| Do _x_ | Amy |\n\nAfter.'
```

The Discord, Bluesky and Mastodon lints already warn that tables don't render there (`thrds/lint.py`). Slack can be the platform where they do.

## Approach: lift tables into `table` blocks

Same shape as images ([editable-image-blocks]): the doc stays plain Markdown. The wire boundary (`SlackClient.post` / `edit`) lifts each table into a `table` block, and read-back (`_message_markdown`) turns the block back into a Markdown table.

Why `table` blocks rather than sending the whole message as a `markdown` block:

- The rest of the message keeps its current path: `section` mrkdwn, staging chrome, the `fallback_text` cap and the section / block limits. Only messages with tables change.
- A `markdown` block is stored as whatever blocks Slack translates it into, with its `block_id` dropped. Read-back would have to invert Slack's translation, which is the same class of problem as the made-up `block_id`s `4eaecc5` had to leave out of the rewrite hash.
- A `table` block's cells are structured, so read-back is deterministic.

## Phase 0: probe Slack

The docs leave gaps that decide the design. Before writing code, post probe messages and record what Slack does. Posting needs Ryan's OK each time. Use a throwaway private channel or a self-DM, with both a user (`xoxp-`) and a bot (`xoxb-`) token. Save each message's raw `conversations.replies` JSON under `tests/fixtures/slack-table/`, so the fake-transport tests replay real shapes.

1. **Placement**: `[section, table, section]`. Does the table render between the sections, or move to the end of the message?
2. **Count**: two tables in one message. Accepted? (The docs give a per-message character limit but no table count.)
3. **`chat.update`**: add a table to a message, change one, remove one. (The docs only mention `chat.postMessage`.)
4. **Read-back shape**: are cells echoed as sent (`raw_text` text, `rich_text` elements, `column_settings`, `null` entries)? Does Slack add a `block_id`, defaults, or a `rich_text` block beside the table? Is `text` echoed as sent?
5. **Header**: does Slack style the first row as a header?
6. **`rich_text` cells**: bold, italic, strike, inline code, link, user mention and emoji.
7. **`raw_number`**: how it renders compared with `raw_text` (default alignment?).
8. **Ragged rows**: rows with fewer cells than the first. Rejected, padded, or rendered short?
9. **Limits**: 101 rows, 21 columns and 10,001 characters. Which error codes come back?
10. **Phones**: iOS and Android rendering (screenshots).
11. **For comparison**: a `markdown` block holding the same table. Which blocks does Slack store? That decides how to read foreign messages like the one above.

Record the results in a "Probe results" section here before Phase 1.

## Phase 1: Python (`thrds.slack`)

### Doc syntax

A GFM pipe table that is its own paragraph (a blank line, or the message start / end, on each side), outside code fences:

```
| Work | Owner | Issue |
| :--- | --- | ---: |
| Validate **10k** envs | Amy | [#1](https://example.com/1) |
```

- Header row, separator row, then zero or more body rows. The header row becomes the table's first row (styled per probe 5 and the open question below).
- Separator colons set `column_settings[i].align`: `:---` left, `:---:` center, `---:` right. A plain `---` sends `null` (Slack's default).
- `is_wrapped` has no Markdown spelling. It's left at Slack's default (unwrapped, horizontal scroll) for now.
- Cells: `\|` is a literal pipe, inside inline code too (GFM's rule). A cell with no inline Markdown is sent as `raw_text`. Any other cell is sent as `rich_text` built from its inline Markdown: bold, italic, strike, inline code, links, `<@U…>` mentions and `:emoji:`.
- Ragged rows are padded or cut to the header's width, as GFM renders them (subject to probe 8).
- New module `thrds/tableblock.py`, alongside `imageblock.py`: `TableRef`, `split_tables(body) -> list[str | TableRef]`, `to_block`, `from_block`, `table_markdown`. It reuses the table regexes now private to `lint.py` (`_TABLE_SEP_RE`, `_TABLE_BODY_RE`), moved somewhere both can import.
- Cells need an inline-Markdown → `rich_text` elements converter. Python has only the other direction (`richtext.render`). TS has element builders (`rich.*` in `src/mrkdwn.ts`) to mirror.

### Send

- `post` / `edit` (not `raw`): the body splits into segments in doc order. Prose segments go through `_md_to_slack` and `section_blocks`. Tables become `table` blocks. Trailing images follow, as today.
- `text` stays `fallback_text(_md_to_slack(body))`, so notifications show the table as pipe lines.
- Limits raise `ValueError`, naming the table and the limit, like the section and block limits: 100 rows, 20 columns, 10,000 characters across all tables' cells in the message, `SLACK_BLOCKS_LIMIT` blocks overall, and the table count from probe 2.
- Staging chrome works as it does with images: a draft's footer folds into the last section, and a finalized thread's `context` footer goes after all blocks. A message with a table is a block message, so Slack drops its Edit affordance even as a draft, as it does for drafts with images.
- An `edit` whose doc no longer has a table sends `blocks: []` (the existing declarative path, once no tables, no images and text within the limit), which removes the live table.
- `raw=True` posts and edits are unchanged: no lifting.
- Export a `table_block(rows, aligns=…)` helper for callers that build blocks themselves (parity with TS's `table`).

### Read-back (`_message_markdown`)

- thrds' own messages: walk the blocks in order, `section` → mrkdwn → Markdown, `table` → Markdown table, joined with blank lines. Images are appended as today.
- `raw_text` cells come back verbatim with `|` escaped. `rich_text` cells go through `richtext.render`'s element renderer.
- Foreign messages carrying `table` blocks (if probe 11 shows a `markdown`-block table is stored as one) render in place on the `rich_text` path too. Today `richtext.render` skips unknown block types, so a pulled table would vanish.

### Idempotence: canonical tables

`core.sync` compares local content with read-back content verbatim (`core.py:473`), and read-back can only spell a table one way. A doc table with padded columns (`| a   | b |`) or without outer pipes would never match, and would be re-edited on every run.

So tables get a canonical form:
- outer pipes, and one space around each cell;
- separators `---`, `:---`, `:---:` or `---:`;
- rows padded to the header's width.

An optional `ThreadClient.canonical(content) -> str` hook applies it. `core.sync` applies it to `desired_contents`, and it defaults to identity, so other platforms are unchanged. Slack's `canonical` rewrites tables only, and only those `split_tables` would lift. After the first `pull`, the doc holds canonical tables.

Rejected:
- Lifting only tables already in canonical form: any other table would silently stay pipe text.
- Storing each table's source spelling in message metadata: more state for a cosmetic difference.

### Rewrite (`thrds.rewrite`)

- `Content.hash` already leaves out top-level `block_id` (`4eaecc5`). If probe 4 shows Slack normalizes tables on read (added defaults, converted cells), extend `_canon` so a re-read table isn't reported as changed or stale.
- `sendable`: tables count toward `SLACK_BLOCKS_LIMIT`. The 4,000-byte `text` fallback logic is unchanged.

### Tests (exact equality throughout)

- `split_tables`: a table mid-message, at the start, at the end, inside a code fence (not lifted), escaped pipes, alignment, ragged rows, no outer pipes.
- `post`: the exact `[section, table, section, image]` payload and its `text` fallback.
- Round trip: post, then the fake transport echoes a probe-recorded shape; `_message_markdown` equals `canonical(content)`. A sync of a padded table converges in one edit, then no-ops.
- Limits raise with exact messages.
- An edit that removes the doc's only table sends `blocks: []`.
- Rewrite: the hash is equal across two reads of a recorded table message.

## Phase 2: TS (`ts` branch)

TS's `SlackClient` sends caller-built blocks and doesn't lift Markdown, so:

- A `table(rows, { align?, wrap? })` builder in `src/mrkdwn.ts`, beside `section` and `image`. Cells are a `string` (→ `raw_text`) or a `Block` (`rich_text`, from `rich.*`). It throws `RangeError` past the row, column and character limits, and is exported from `src/index.ts`.
- `src/rewrite.ts` / `src/rewrite-slack.ts`: the same `_canon` changes as Python, with fixture hashes regenerated.
- A README section.

## Other platforms

Discord, Bluesky and Mastodon lints keep their table warnings. GitHub clones (`thrds github`) pass Markdown through. No change.

## Open questions

- **Header row**: if Slack doesn't style the first row (probe 5), should thrds send header cells bold and strip the bold from the first row on read-back? A header cell its author wrote bold would then be ambiguous.
- **Wrapping**: Slack's default (unwrapped, horizontal scroll) or `is_wrapped: true`? Per doc, per column, or a client option?
- **Canonical form**: minimal (proposed) or column-aligned? Aligned depends on display width (CJK, emoji), so it isn't deterministic.
- **Table count**: if Slack allows one table per message (probe 2), should a second one raise, or stay pipe text with a warning?

[table block]: https://docs.slack.dev/reference/block-kit/blocks/table-block
[markdown block]: https://docs.slack.dev/reference/block-kit/blocks/markdown-block
[editable-image-blocks]: done/editable-image-blocks.md
