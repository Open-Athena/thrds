# `PlanView`: semantic diffs from the versions engine

## Status

Proposed 2026-12-24, from disky (the hf deployment's session), while reviewing a digest re-apply's rewrite plan in disky's `/admin/slack`.

- Phase 1 (requirements 1, 2, 4, 5; `slack` / `compact` / `lines`): done 2026-12-24 (`ts` 3d39a35), checked in Chrome (below). Built against the first version of requirement 3, whose `slack` view (both sides, each marked) the revision replaces with `thread`.
- Phase 2 (the revision: requirement 3's `thread` view, 6, 7): done 2026-12-24 (`ts` d7f4023), checked in Chrome and at phone width (below).
- Left for disky: re-vendor (`site/package.json`'s pin) and check `/admin/slack` on a digest re-apply.

Phase 1, built with these details:

- **Reading Slack's stored form:** `src/versions/read.ts` ports Python's reader: `mrkdwn.to_markdown`, `richtext.render_elements`, `tableblock.cell_markdown` and `SlackClient._message_markdown`'s choice of source (block by block, an app's `section`s, Slack's `rich_text` parse, else `text`). Unlike pull, it reads `context` blocks' text (an app's footer) and leaves no draft chrome off. Parity: `scripts/read_ts_fixtures.py` (py) records every input the Python reader's own tests pass those three functions, and what each gave (`tests/fixtures/slack-read.json`, 309 cases); `scripts/sync-rewrite-bundle` regenerates it.
- **Emoji names:** a `:name:` the `emoji` library doesn't know (Slack's own `:large_green_circle:`, a workspace's custom ones) becomes an emoji element, which the view draws from the app's `emoji` map (else `COMMON_EMOJI`); code keeps it as text.
- **The diff:** `src/versions/rewrite.ts`: `rewriteDiff(action, pair)` is `Differ.messageDiff` over the two sides read that way, with the similarity scores `merge` reads. A sender change is listed on its own line, as before; a files change too ("Files: F1 → F1, F2").
- **One drawing:** `ActionDiff` (`src/plan-view/diff.tsx`) draws a message diff in `slack` (each side marked) or `compact`; the viewer's plan pane draws its actions with it too, so its `slack` view now marks each side's changes, where it showed each side unmarked.
- **Lazy engine:** `PlanView` loads `rewrite-diff.tsx` (the engine, its emoji table) with `React.lazy`; the library build keeps them in a chunk only that import reaches (~600 KB unminified). The thresholds' choices and defaults live in `src/plan-view/thresholds.ts`, shared with the viewer, so the main chunk shows them without the engine.
- **Views and thresholds:** a toolbar choice of view, replacing the per-row `Rendered | Diff`; `merge` applies in `compact`, `pair` in both diff views. New props: `initialView`, `initialMerge`, `initialPair`. In `slack`, an edit either side of which `renderContent` draws shows both sides its way, unmarked.
- **Tests:** `tests/versions/read.test.ts` (parity, and `messageMarkdown`'s choice of source), `tests/versions/rewrite.test.ts` (the acceptance cases below, an app's sections and footer, emoji names), `tests/plan-view.test.tsx` (the toolbar's states, each view's drawing, the files line, `RewriteDiff`'s markup).
- **Checked in Chrome** on a digest-like fixture plan (`slck rewrite review`'s server on a fresh build): an OP of sections, a context footer and an image, with a figure changed, a line split, a link's URL moved and the footer's date changed; replies with figures changed, escaping alone, an added list line, and a repost with a new sender. `slack` marked each side; `compact` drew each inline; `merge` at 50% merged the footer's edit, at never stacked every edit; `pair` at 50% left the repost's rewrite unpaired; `lines` showed the raw text, both thresholds off.

Phase 2, built with these details:

- **Views:** `thread` (the default), `compact`, `lines`. `slack` (both sides, each marked) left `PlanView`; the viewer's plan pane keeps it through `ActionDiff`, which gained an `inline` view (a diff's blocks without a head, `DiffBlocks`) for drawing inside a message's chrome.
- **The thread:** `src/plan-view/thread.tsx`, drawn with the viewer's Slack-pane styles (now in `PLAN_VIEW_CSS`) and `Avatar`. Each message: avatar (its sender's icon, else an initial), name (`sender.username`, a context message's `name`, else "App"), time (from its ts, with the ts in a tip; a post's is "new"), then for a planned message its checkbox, kind badge, reason and outcome. A planned message's left bar takes its kind's color. `marked`: an edit or repost is the engine's diff in place, a sender or files change under its name, a delete struck, a post as itself; `now` leaves posts out, `planned` deletes. The reply count leaves a struck delete out. A run of channel messages with no replies draws as one "Channel" pane, between the threads in ts order.
- **Order:** `src/plan-view/order.ts`. `planThreads(actions, context)` groups by channel and thread, orders by ts as decimals (`tsCompare`), the first message first, a post (its key isn't a ts) after the rest in the plan's order; a context message the plan also has is dropped. `slackOrder` gives `compact` and `lines` the same order.
- **Context and filters:** a message the filters leave out, a `noop` (the default filters leave it out), and every `context` message draws dimmed and plain; a run of four or more such replies collapses to its first and last until "N more replies" is clicked; a thread with nothing the filters show isn't drawn. `context` is `ContextMessage[]`: `RewriteContent` plus `ts`, and optionally `thread_ts`, `channel` (default: the plan's in that thread) and `name`.
- **The app's renderer:** in `thread`, an edit either side of which `renderContent` draws shows its planned side that way, with the side as it is now folded under it ("now").
- **New props:** `initialMode` (`marked` / `now` / `planned`), `context`. The thresholds apply in `compact` and in `thread`'s `marked`.
- **Found on the way:** `Mrkdwn` read a stray `<` (`spend < budget, see <url|the sheet>`) as the start of a link, swallowing the text up to it; a link now starts right after its `<` and holds no `<`, as Slack reads it. Fixed after (`ts` 56444a8): the engine marked a clause appended at a line's end with the line's last word (`the [-year-]{+year so far+}`), since a word's match key keeps the spaces after it; it now keeps that word (`the year{+ so far+}`). That re-recorded 161 segment lists in the retired Python engine's recorded diffs (`versions-fuzz.json`, `versions-engine/edits.json`), each checked to rebuild both sides and mark less.
- **Tests:** `tests/plan-view.test.tsx`: a reader for the thread's markup (panes, counts, collapsed runs, each message's bar, flags, name, kind, notes and marked text); the thread in each mode over a plan out of ts order with a noop first message, a delete, a post and top-level messages either side; filters as context; `context` with a collapsed run and a replaced copy; sender, files, selection and outcome; the app's renderer; `tsCompare`; the stray `<`.
- **Checked** on a digest-like plan out of ts order (`slck rewrite review`'s server, fresh build), in Chrome: `marked` / `now` / `planned`, the collapsed run opened, `merge` at never and `pair` at 50% in `marked`, `compact` (same order, thresholds live) and `lines` (thresholds off). At phone width (Playwright, Pixel 7): `thread` and `compact` are one column, no sideways scroll.

## Context

A bulk rewrite's review (`PlanView`, `@open-athena/thrds/plan-view`) shows each action's message before and after, rendered as Slack would, or as a text diff. That text diff is `lineDiff`: an LCS over whole lines. Apps embed the view behind their own auth: disky's `/admin/slack` reviews each digest re-apply this way, and `slck rewrite review` serves it locally.

The version viewer already does better. Its engine (`src/versions`) aligns messages and diffs within each one by word (a link's URL counts even when its text is unchanged), tables by cell and code by line. A slightly edited line shows as one line with its changes marked, and a heavily rewritten one as its old line above its new one (`merge` / `pair`). Since `viewer-pending-changes` phase 2, it draws a push or promote plan this way too: `planJson` gives each action its sides and `differ.messageDiff(before, after)`, and `PlanPane` draws them in the current view (`slack`: both sides with `SlackMessage`; `compact`: one `MessageView` diff per action).

A rewrite plan is the same shape: per message, what Slack has now and what would be sent. What a digest re-apply changes is small: a figure, a unit, a clause added to a line, a line split in two. A line diff marks the whole line deleted and re-added, so the reviewer has to compare the two by eye. That's the comparison a review page should make for them.

## Requirements

1. **`PlanView` diffs with the versions engine.** For an `edit` or `repost`, the diff is `Differ.messageDiff` over the old and new content, drawn as the version viewer draws a message's versions. Where a message has `blocks`, the diff covers their text (as `messagePayload` / the engine read blocks), not only `text`.
2. **Slack's stored form in.** A plan's `old` is the message as Slack stores it (mrkdwn: `<url|text>` links, `&amp;` / `&lt;` / `&gt;`, `<@U…>` mentions, `:emoji:`), and its `new` is what would be sent. Both are read into the engine's message form the same way, so a change only in escaping or link syntax that Slack stores identically isn't a change. This is the same rule as `sameContent`. A link whose text is unchanged but whose URL moved is a change, as in the viewer.
3. **Views.** These replace today's per-card `rendered | diff` toggle:
   - `thread` (the default): the plan as the thread it changes, drawn like Slack's thread pane (the viewer's `SlackPane`: avatar, name, the OP, the reply count, then the replies). Each changed message appears once, as Slack would show it after the change, with its changes marked in place: inserted words highlighted, deleted words struck through beside them (as `compact` marks them). The page then still looks like the thread, and a reviewer sees each edit among its neighbours. A page-wide toggle shows the thread as it is now, as planned, or with the changes marked (the default).
   - `compact`: the changed messages alone, one rendered message each with its changes inline (today's card list, without the side-by-side copies).
   - `lines`: today's line diff, kept for raw text and for a plan whose text isn't markdown.
   
   The `merge` / `pair` thresholds are adjustable, as in the viewer, with the same defaults. A change to the sender (name, icon) or files is marked on the message itself in `thread` ("sender: A → B" under its name), and on its own line in the other views.
6. **Thread order.** Messages are listed as Slack lists them: each thread's OP, then its replies oldest first (by `ts`), in every view, whatever order the plan's actions come in. A message the plan leaves as it is (a `noop`) is drawn plain and dimmed in `thread`, as context; the kind filter still hides it in `compact` and `lines`. An optional `context` prop takes the thread's other messages (as `RewriteContent` with their `ts`), so an app that re-applies a few replies can show them in their whole thread; the thread view collapses long unchanged runs ("12 more replies"), as Slack collapses a thread.
7. **Phone width.** `thread` is one column, so it reads on a phone. `compact`'s side-by-side layout stacks there.
4. **One drawing.** `PlanView` and the viewer's `PlanPane` share the per-action component, so the two can't drift apart. The engine's emoji table and the diff code stay out of an app's main bundle if they're heavy (a lazy import is fine), since apps embed `plan-view` in admin pages.
5. **Same exports.** Embedding apps take it with a re-vendor and no code change: `PlanViewProps` keeps its fields, plus an optional initial view, thresholds and `context`.

## Acceptance

- Engine tests over rewrite fixtures, asserting the diff's segments exactly:
  - A one-figure edit in a long line is one line with that figure marked, not a delete plus an insert.
  - A line split in two reads as the split.
  - A link's text kept with its URL changed is a change.
  - Slack's escaping of `&` in `old` against a raw `&` in `new` is no change.
- `slck rewrite review` on a fixture plan, checked in Chrome: `thread`, `compact` and `lines` views, both thresholds, and `thread` at phone width. The fixture's actions are out of `ts` order and include a `noop`, so the order and the context are both exercised.
- disky re-vendors (`site/package.json` pins `@open-athena/thrds` by sha) and its `/admin/slack` review shows a digest re-apply as the month's thread with the edits marked in place (checked by the disky session).
