# Slack: send Markdown lists as real bullets (`rich_text` lists)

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
