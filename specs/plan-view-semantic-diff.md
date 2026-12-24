# `PlanView`: semantic diffs from the versions engine

## Status

Proposed 2026-12-24, from disky (the hf deployment's session), while reviewing a digest re-apply's rewrite plan in disky's `/admin/slack`.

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
