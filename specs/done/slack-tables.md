# Native Slack tables

## Motivation

Slack renders real tables in messages now, two ways ([table block], [markdown block]):

- **`table` block**: Block Kit's structured table. Rows of cells (`raw_text` or `rich_text`; the docs also list `raw_number`, which Slack rejects, see probe 7), optional per-column `column_settings` (`align`: left / center / right; `is_wrapped`). Limits: 100 rows, 20 cells per row, 10,000 characters of cell text per table (the docs say per message; probe 9).
- **`markdown` block**: takes standard Markdown, GFM pipe tables included. All `markdown` blocks in a payload share 12,000 characters; Slack ignores their `block_id`, and "passing a single block may result in multiple blocks after translation".

People can make them too: pasting a Markdown pipe table into Slack's composer turns it into a table (see Probe results). A meeting follow-up in OA Slack (2026-12-07) showed one: a 7×3 table between two paragraphs, with a horizontal scrollbar for its wide first column, posted from a Slack client (`client_msg_id`, no `app_id`) as `[rich_text, table, rich_text]` with `raw_text` cells.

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
- A `markdown` block is never stored as itself: Slack translates it (probe 11), so read-back would have to invert the translation. That is the same class of problem as the made-up `block_id`s `4eaecc5` had to leave out of the rewrite hash.
- A `table` block comes back exactly as sent (probe 4), so read-back is deterministic.

## Phase 0: probe Slack (done 2026-12-08)

The docs left gaps that decide the design, so we posted probe messages and recorded what Slack does: a user token (`xoxp-`) in a self-DM, and a bot token (`xoxb-`) in the bot's DM with that user. Each probe's request, response and stored message (from `conversations.history`) is in `tests/fixtures/slack-table/<probe>.json`, with workspace, user, bot, app and channel ids replaced by placeholders, so the fake-transport tests replay real shapes. `tests/fixtures/slack-table/probe.py` posts them again.

1. **Placement**: `[section, table, section]`. Does the table render between the sections, or move to the end of the message?
2. **Count**: two tables in one message. Accepted? (The docs give a character limit but no table count.)
3. **`chat.update`**: add a table to a message, change one, remove one. (The docs only mention `chat.postMessage`.)
4. **Read-back shape**: are cells echoed as sent (`raw_text` text, `rich_text` elements, `column_settings`, `null` entries)? Does Slack add a `block_id`, defaults, or a `rich_text` block beside the table? Is `text` echoed as sent?
5. **Header**: does Slack style the first row as a header?
6. **`rich_text` cells**: bold, italic, strike, inline code, link, user mention and emoji.
7. **`raw_number`**: how it renders compared with `raw_text` (default alignment?).
8. **Ragged rows**: rows with fewer cells than the first. Rejected, padded, or rendered short?
9. **Limits**: 101 rows, 21 columns and 10,001 characters. Which error codes come back?
10. **Phones**: iOS and Android rendering (screenshots).
11. **For comparison**: a `markdown` block holding the same table. Which blocks does Slack store? That decides how to read foreign messages like the one above.

## Probe results

The user and bot tokens behaved the same (P17 repeats P01 with the bot token).

1. **Placement is kept.** `[section, table, section]` is stored and rendered in that order (P01), as are a table followed by a `context` (P16) and a message that is only a table (P15).
2. **More than one table per message works.** Two tables are accepted (P02), even at 6,000 characters each (P09e). No count limit turned up short of the 50-block one.
3. **`chat.update` works.** It adds a table to a plain message, changes one (cells and `column_settings`), and `blocks: []` removes it, leaving the `rich_text` block Slack derives from `text` (P03b).
4. **Tables are stored exactly as sent.** Slack only adds a top-level `block_id` (P01–P16). That covers:
   - `raw_text` cells;
   - `rich_text` cells with styles, links with and without text, user mentions and emoji;
   - `column_settings`, `{}` entries included.

   Sections gain `verbatim: false`, as they already do. `text` is echoed, with `&` stored as `&amp;` as usual (P09h). A second read returned the same block ids (P01, P06, P11, P15).
5. **Desktop and web bold the first row; phones don't.** On desktop, header cells sent as bold `rich_text` (P05) look the same as plain ones (P01). On iOS the header row is plain, and P05's bold header is bold (probe 10).
6. **`rich_text` cells render** bold, italic, strike, code, links, user mentions and emoji (P06).
7. **`raw_number` is unusable.** Every form is rejected with `invalid_blocks`: a `number`, a `text`, and a numeric or string `value` (P07a–d). Use `raw_text`.
8. **Ragged rows are rejected** with `invalid_blocks` / `uneven_table_rows_not_allowed` (P08). Every row must be the header's width.
9. **Limits.** Each is `invalid_blocks` with this `response_metadata.messages` entry:
   - 101 rows: `no more than 100 items allowed [json-pointer:/blocks/0/rows]` (P09a).
   - 21 cells in a row: `no more than 20 items allowed [json-pointer:/blocks/0/rows/0]` (P09b).
   - 10,001 characters of cell text: `table_character_count_must_not_exceed_10000 [json-pointer:/blocks/0]` (P09d). Exactly 10,000 is accepted (P09c).
     - The limit is per table, not per message as the docs say: two 6,000-character tables are accepted (P09e).
     - It counts code points. 10,000 `é` (20,000 UTF-8 bytes) is accepted (P09f), as is 10,000 code points that include 9,500 emoji (19,500 UTF-16 units; P09g). `&` counts once (P09h).
   - `null` in `column_settings`, which the docs say skips a column: `must provide an object` (P12). `{}` skips one (P12b).
   - An empty `raw_text` (`""`) or an empty `text` element: `must be more than 0 characters` (P14). A `rich_text` cell with an empty `rich_text_section` (`"elements": []`) is accepted and renders blank (P14b).
10. **Phones** (iOS, 2026-12-09):
    - The header row is not bold (P12b, P14b, P16, P09c).
    - A wrapped column (P12b) wraps, but at a fixed width that fills most of the screen, so the columns after it still scroll sideways.
    - An unwrapped column (P12c, `is_wrapped: false`) scrolls sideways, as on desktop.
    - P09c (one column, no `column_settings`, 100-character cells) wraps.
    - A long table ends in an "Open full table" link.
    - P05's header, sent as bold `rich_text`, is bold.
    - P14b's empty `rich_text` cell collapses: row 2's `x` shows under column A, not B. Row 3's `" "` `raw_text` cell renders blank in its own column, with `y` under B.
11. **A `markdown` block is stored translated**, as `[rich_text, table, rich_text]` and never as `markdown` (P11).
    - Its table has `rich_text` cells, each with its own `block_id`, and `column_settings` spelled out from the separator (`:---` becomes `{"align": "left"}`).
    - The paragraph before the table ends in a `"\n\n"` text element.
    - Messages sent through the Slack MCP's `slack_send_message`, which takes Markdown, come out the same way: `rich_text`, a `table` with `rich_text` cells, then a `context`.

Also seen:
- **`raw_text` is literal.** `*x*`, `**x**`, `<@U…>`, `&amp;`, `:tada:` and URLs show exactly as typed, and a `\n` renders a line break (P13).
- **Wrapping**: `is_wrapped: true` wraps a column. Without it, a long cell makes the table scroll sideways. `align` works (P12b).
- **Long tables** fade out after about 10 rows (P09c, P09e).
- **People can make tables by pasting.** A Markdown pipe table pasted into the web composer becomes a "Table with 3 rows and 2 columns" attachment in the draft. An HTML table pasted there becomes tab-separated text. Nothing was sent from the composer. The OA example above is consistent with this path.

## Phase 1: Python (`thrds.slack`, done 2026-12-09)

Built as below, except where marked **Later**.

### Doc syntax

A GFM pipe table outside code fences:

```
| Work | Owner | Issue |
| :--- | --- | ---: |
| Validate **10k** envs | Amy | [#1](https://example.com/1) |
```

- Header row, separator row, then zero or more body rows.
  - The separator needs a pipe and as many cells as the header; each cell is one or more dashes, with optional colons (GFM).
  - As in GFM, a table can follow a line of prose with no blank line between (`## Results` right above it); that line stays prose.
  - Body rows end at the first line without a pipe. GFM would read that line as a one-cell row, but the canonical form puts a blank line before it, so GitHub then agrees.
- Header cells are sent as bold `rich_text`, because phones don't bold the header row themselves (probes 5, 10). Read-back drops that bold, so `**Work**` and `Work` are the same header cell.
- Separator colons set `column_settings[i].align`: `:---` → `{"align": "left"}`, `:---:` → center, `---:` → right. A plain `---` sends `{}` (`null` is rejected, probe 9). `column_settings` is left out when every entry is `{}`, and cut after its last non-empty entry.
- Cells:
  - `\|` is a literal pipe, inside inline code too (GFM's rule).
  - A cell with no inline Markdown is sent as `raw_text`, which Slack shows literally (probe 13).
  - Any other cell is sent as `rich_text` built from its inline Markdown (`inline_elements`): bold, italic (`*x*` or `_x_`), strike, inline code, links (`[text](url)`, `<url>`, bare URLs), `<@U…>` / `<#C…>` / `<!here>` / `<!subteam^…>` mentions, standard `:emoji:`, custom emoji as the doc writes them (`![:name:](file)`), and backslash escapes. An unknown `:name:` stays text.
  - Read-back writes a `raw_text` cell verbatim, unless it would lift back as markup (P13's `*not bold*`); then its markup characters are backslash-escaped, so it lifts back to the same `raw_text`.
  - An empty cell is sent as a `raw_text` space (`" "`): an empty `raw_text` is rejected (probe 9), and an empty `rich_text` section looks collapsed on phones (probe 10). Read-back turns a whitespace-only cell, or an empty `rich_text`, into an empty cell.
  - `<br>` is a line break within a cell (`raw_text` renders `\n` as one, probe 13), and read-back writes a cell's line breaks as `<br>`.
- Ragged rows are padded with empty cells, or cut, to the header's width, as GFM renders them. Slack rejects uneven rows (probe 8).
- A style comment that doesn't parse, or isn't directly above a table, raises `ValueError` rather than going out as text.
- Module `thrds/tableblock.py`, alongside `imageblock.py`: `Table`, `split_tables(body) -> list[str | Table]`, `inline_elements`, `cell_block` / `cell_markdown`, `table_block`, `to_block` / `from_block`, `table_markdown`, `canonical`. It owns the table regexes `lint.py` used (`TABLE_SEP_RE`, `TABLE_BODY_RE`); the separator regex now takes one or more dashes, as GFM does, for lint too.
- Cell rendering reuses `richtext.render_elements`, factored out of `richtext.render`.

### Styling, per table

Slack lets a table vary three things:
- each column's `align`;
- each column's wrapping (`is_wrapped`);
- each cell's formatting.

The header row is always bold (thrds bolds it, see Doc syntax). There are no widths, colors or borders.

- **Alignment**: the separator row, as above.
- **Cell formatting**: inline Markdown, as above.
- **Wrapping**: Markdown has no spelling for it. Use an HTML comment on the line directly above the table:
  - `<!-- table: wrap -->` wraps every column.
  - `<!-- table: wrap=1,3 -->` wraps columns 1 and 3 (1-based).
  - `<!-- table: nowrap -->` overrides a doc default of `wrap`.

  Rendered Markdown (gists, GitHub) hides the comment. Slack's `post` / `edit` strip it before sending, and read-back writes it from `column_settings`, so it round-trips.
- **Defaults**: thrds wraps every column unless told otherwise (decided 2026-12-09): agent-written tables often have one long prose column, which would otherwise scroll. `<!-- table: nowrap -->` gives Slack's own default. A table's own comment overrides the default.
  - `SlackClient(table_wrap=False)` changes the default for a client, and `post` / `edit` take `table_wrap=` for one message. Read-back writes a style comment only where a table differs from the client's default.
  - Callers that build blocks themselves use `table_block(…, wrap=…)`.
  - Later: a doc-wide default in frontmatter (`table.wrap: false`) or `thrds.yml`. No frontmatter field reaches `SlackClient` today, so this needs its own plumbing.

This is per table, which also covers per message: a message's tables are styled one by one.

### Send

- `post` / `edit` (not `raw`): the body splits into segments in doc order (`SlackClient._lift_tables`). Prose segments go through `_md_to_slack` and `section_blocks`. Tables become `table` blocks. Trailing images follow, as today. A body without tables takes the old path unchanged.
- `text` is `fallback_text` of the body with its tables as pipe lines, so notifications show them that way. Style comments are left out of it.
- Limits raise `ValueError`, naming the table and the limit (`Table 2 has 101 rows, over Slack's 100 per table`), like the section and block limits. They are probe 9's:
  - per table: 100 rows (header included), 20 columns, and 10,000 code points of cell text;
  - overall: `SLACK_BLOCKS_LIMIT` blocks.

  For a `rich_text` cell, the cell text is its elements' `text`. Mentions, emoji and links without text are counted by name / URL until a probe says otherwise.
- Staging chrome works as it does with images. A draft's footer folds into the last section (or a section of its own after a closing table, which read-back drops), and a finalized thread's `context` footer goes after all blocks (probe 1: a `context` after a table is fine). A message with a table is a block message, so Slack drops its Edit affordance even as a draft, as it does for drafts with images.
- An `edit` whose doc no longer has a table sends `blocks: []`, which removes the live table (probe 3). That is the existing declarative path, taken once the message has no tables, no images and its text fits the limit.
- `raw=True` posts and edits are unchanged: no lifting.
- `table_block(rows, aligns=…, wrap=…)` is exported from `thrds` for callers that build blocks themselves (parity with TS's `table`). It raises on uneven rows and past the limits.

### Read-back (`_message_markdown`)

- Any message with a `table` block reads block by block (`_markdown_with_tables`), joined with blank lines; images are appended as today.
- thrds' own: runs of `section`s go mrkdwn → Markdown (a draft's chrome split off the last run), and each `table` becomes a Markdown table, with a style comment where its wrapping differs from the client's default.
- `raw_text` cells come back verbatim (escaped where they'd lift as markup, see Doc syntax), with `|` escaped. `rich_text` cells go through `richtext.render_elements`, and an empty one is an empty cell.
- Foreign messages that carry `table` blocks (from people pasting, from `markdown` blocks, from the Slack MCP) have `rich_text` blocks instead of sections. Each renders in place through `richtext`, where before only the first `rich_text` block did, and a pulled table vanished. Their cells' own `block_id`s are ignored.

### Idempotence: canonical tables

`core.sync` compares local content with read-back content verbatim (`core.py:473`), and read-back can only spell a table one way. A doc table with padded columns (`| a   | b |`) or without outer pipes would never match, and would be re-edited on every run.

So tables get a canonical form:
- outer pipes, and one space around each cell;
- separators `---`, `:---`, `:---:` or `---:`;
- rows padded to the header's width;
- the style comment only when the wrapping differs from the default, spelled `wrap`, `nowrap` or `wrap=<columns>` (ascending, comma-separated).

The canonical form is defined as the round trip through the block: `table_markdown(from_block(to_block(t)))`. Whatever read-back can't tell apart then collapses the same way on both sides: header bold, `_x_` and `*x*`, `:tada:` and 🎉, `<url>` and `url`.

Links Slack makes on its own get the same treatment across the whole body (see Live check): read-back drops them, and `canonical` rewrites `[x.io](http://x.io)`, `[a@b.co](mailto:a@b.co)` and `<https://…>` to the text Slack reads back (`mrkdwn.slack_canonical_links`).

A `ThreadClient.canonical(content) -> str` hook applies it, and Slack's rewrites only the tables `split_tables` would lift. `core.sync` compares `existing.content == client.canonical(desired)` and defaults to identity, so other platforms are unchanged. It still sends the doc's own content, since `post` / `edit` key staging chrome and metadata by content (`_chrome_by_content`, `_metadata_by_content`). After the first `pull`, the doc holds canonical tables.

Rejected:
- Lifting only tables already in canonical form: any other table would silently stay pipe text.
- Storing each table's source spelling in message metadata: more state for a cosmetic difference.

### Rewrite (`thrds.rewrite`)

- `Content.hash` already leaves out top-level `block_id` (`4eaecc5`). Probe 4 found no normalization of tables, and the cells' own `block_id`s in translated tables were stable across reads (P11), so `_canon` needs no change. Revisit if a re-read table is ever reported as changed.
- `sendable`: tables count toward `SLACK_BLOCKS_LIMIT`, and each must fit the per-table limits (`table_limit_error`). The 4,000-byte `text` fallback logic is unchanged.

### Tests (exact equality throughout)

`tests/test_tableblock.py` (the module) and `tests/test_slack_tables.py` (through `SlackClient` and `core.sync`):

- `split_tables`: a table mid-message, at the start, at the end, after a line of prose, inside a code fence (not lifted), escaped pipes, alignment, ragged rows (padded / cut), empty cells, no outer pipes, style comments and their errors.
- Inline Markdown → elements, cells both ways, `raw_text` read-back escaping, limits with exact messages (the 10,000 counts code points, P09f / P09g shapes), and `canonical` idempotence.
- `post`: the exact `[section, table, section, image]` payload and its `text` fallback; staging chrome, draft and finalized.
- Read-back of recorded shapes: ours (P01, P05, P06, P12b, P13, P14b) and foreign (P11: `rich_text` cells with their own `block_id`s, spelled-out `align`).
- Round trip and sync: a padded table posts, reads back canonical, and later syncs skip; a change edits once.
- An edit that removes the doc's only table sends `blocks: []`.
- `sendable` rejects an oversized table.
- Not written: a hash test across two reads of a table message. The re-reads of P01, P06, P11 and P15 returned identical blocks, so a second recorded read would be a copy of the first.

### Live check (2026-12-09)

One message posted to the self-DM through `SlackClient.post`: a left / center / right aligned table with bold, italic, strike, code, a link, an emoji and an empty cell, prose between, and a second table under `<!-- table: wrap=1 -->` with a `<br>`. Both tables read back exactly as `canonical` spells them.

The prose didn't: Slack auto-links a bare domain it recognizes as `<http://d|d>` and an email as `<mailto:e|e>`, inside code spans too (`` `SlackClient.post` ``, since `.post` is a TLD; `README.md` and `setup.py` were left alone), and wraps a bare URL as `<url>`. It does this to a text-only message's `text` as well as to a `section`'s, so this predates tables: a doc with such a name re-edited on every sync. Read-back now keeps the text that was sent (`mrkdwn.slack_autolinked`, in `to_markdown` and in `richtext`, which also merges the code span Slack split around the link), `to_markdown` turns `<url>` into the bare URL and converts `mailto:` links, and `canonical` maps the spelled-out forms. After the fix, a re-read of the live message equals `canonical(body)`.

Slack still shows the auto-link (a linked `SlackClient.post` in a code span). Sections could avoid it with `verbatim: true`, but then bare URLs would need explicit `<url>` wrapping, and a text-only message has no such switch.

## Phase 2: TS (`ts` branch, done 2026-12-09)

TS's `SlackClient` sends caller-built blocks and doesn't lift Markdown, so it gets a builder instead (`d9c25af` on `ts`):

- `table(rows, { align, wrap, header, name })` in `src/mrkdwn.ts`, exported from `src/index.ts` with `tableLimitError`, `EMPTY_CELL` and the `TABLE_*_LIMIT`s.
  - Cells are a `string` (→ `raw_text`; blank → `" "`, since an empty `rich_text` collapses on phones, probe 10) or a `Block` (`rich_text`, from `rich.*`).
  - The header row goes out bold, as in Python: a string cell as bold `rich_text`, a `Block` cell with its text and links bolded. `header: false` skips it.
  - `align` / `wrap` are per column; a skipped column is sent as `{}`, and trailing ones are dropped.
  - It throws `RangeError` on uneven rows and past the row, column and 10,000-code-point limits.
- `sendable` checks each table's limits, as Python's does. No `_canon` change (see above).
- In place of a two-reads hash test (see Phase 1's Tests), `rewrite-hashes.json` gains two table messages from Python: ours, and P11's (cell `block_id`s kept). TS's `contentHash` matches both, and `table(...)` builds the same block as Python's `table_block`.
- TS has no Markdown read-back, so the Live check's auto-link fix has nothing to change there.
- A Tables entry under the README's Builders.

## Other platforms

Discord, Bluesky and Mastodon lints keep their table warnings. GitHub clones (`thrds github`) pass Markdown through. Later: strip table style comments on Discord, Bluesky and Mastodon too (with a matching `canonical`, or every sync would re-edit), which send them as text for now.

## Open questions

Decided 2026-12-09: wrap by default, `<!-- table: wrap=1,3 -->` above the table, and the minimal canonical form (column-aligned would depend on display width, which isn't deterministic for CJK and emoji).

Confirmed on a phone 2026-12-09: a header sent as bold `rich_text` is bold (P05), and a `" "` cell renders blank in its own column (P14b row 3).

[table block]: https://docs.slack.dev/reference/block-kit/blocks/table-block
[markdown block]: https://docs.slack.dev/reference/block-kit/blocks/markdown-block
[editable-image-blocks]: editable-image-blocks.md
