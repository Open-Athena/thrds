# Version viewer: a Slack-like view, and more ways to draw a revision

Follows `specs/version-viewer.md` (Phase 1 done). Found while using the viewer on a real draft, from a laptop and a phone.

## Status

- **Done**: `-H/--host` (below), and the revision-switch crash (`ts` `e294609`, bundle vendored on `py`; checked in Chrome 159 on a demo session: switching revisions keeps the page, no console errors).
- **Done**: GitHub-style highlights (below; `ts` `3b83038`, bundle vendored on `py`), since replaced by `merge` / `pair` thresholds (below, 2026-12-22).
- **Done** (2026-12-21): the `view` axis, with the Slack-like view, `source` and `blocks`, and the rail as a drawer on phones (`ts` `2b9d123`, bundle vendored on `py`). What was built, and where it differs from the proposal below:
  - **API**: `GET /api/messages/<sha>` (`thrds.versions_view.messages_json`): each message's Markdown, sender, icon, ids and, on a Slack session, `payload`, the body `post` would send, built offline by `SlackClient.message_payload` (factored out of `post`; `test_message_payload_is_what_post_sends`). Also `me` (the session repo's git `user.name`), custom emoji files, and characters for the standard emoji payloads name. Tests: `test_messages_carry_markdown_and_the_slack_payload`, `test_messages_name_the_emoji_a_payload_uses`.
  - **`view`** (`?view`, `v` cycles; buttons beside the modes): `compact` (as before), `slack`, `source`, `blocks` (`src/version-view/views.tsx`). They work in `rendered` and `split`. `lines` diffs the files in every view, so the view buttons are disabled there.
  - **Changes** are marked per message, from the diff's alignment: a bar on the left, green added, red removed, amber edited. In `rendered` the after side shows, with a removed message faded in place and not counted in "N replies". The bars are always on; they don't change how the message itself looks.
  - **`slack`**: the thread pane (title "Thread" and the target channel), each message's avatar, name and time, "N replies", then the replies, with consecutive messages from one sender grouped as Slack groups them. Bodies are the payload's Block Kit through `plan-view`'s `BlockView`, which now draws `table` blocks. Lato 15px, Slack's light and dark colors. `split` shows a pane per side.
  - **Names and avatars**: the session's own messages show `me`, others' their `@name` or sender profile; avatars are a sender profile's icon, else an initial on a color picked from the name. Nothing is fetched from Slack, so real names and photos for others are still open (record them at `push` / `pull` if wanted).
  - **Times** come from a message's prod id, else its staging id; a draft has none.
  - **Channels** show as `#name` from `thrds.yml`'s `channel_names`. `push` now fills it for every thread with a target, drafts included; before, only posted threads were named, so a draft's header showed the channel id. Test: `test_resolve_channel_names_names_a_drafts_target`.
  - **Not done**: the channel view (the OP in the channel with its "N replies" row): the thread pane alone shows what readers read.
  - **Phones** (≤ 760px): one column; the rail opens from a "☰ revisions" button and closes on picking a revision; panes and split sides stack.
  - **Checked** in Chrome (dark mode) on a session with lists, a table, nested items and an edited reply: `slack` in `rendered` and `split`, `blocks` in `split`, and at 390px wide (in an iframe; the window wouldn't shrink that far). Not checked from a second device.

- **`slck versions -H/--host`** (default `127.0.0.1`) binds another address, e.g. the laptop's tailnet IP, so a phone on the tailnet can open the viewer. Test: `test_serve_binds_the_host_given`.
- `versions_cli.err` is now a plain function. The old `partial(print, file=sys.stderr)` captured stderr at import, so CliRunner's `r.stderr` never saw it: the trap `cli.err`'s docstring describes.
- **Closed** 2026-12-25, with two things not done: the channel view (left out on purpose, above), and a check from a second device over the tailnet (`-H`).

## Bug: selecting a revision blanks the page (fixed)

- **Repro**: `slck versions` in Chrome 159, then click any rail row other than the selected one. The page goes blank. The console shows `TypeError: c is not a function`, thrown from React's effect cleanup (`commitHookEffectListUnmount`).
- **Root cause**: `src/version-view/main.tsx:82` is `useEffect(() => selected.current?.scrollIntoView({ block: "nearest" }), [b])`. The arrow returns `scrollIntoView`'s result. Chrome 159's `scrollIntoView` returns a Promise: in the page, `Object.prototype.toString.call(document.body.scrollIntoView())` gives `[object Promise]`. React keeps that as the effect's cleanup, then calls it when `b` changes.
- **Fix**: give the effect a block body. It's the only expression-bodied `useEffect` in `src/` on `ts`. TypeScript can't catch this, because `lib.dom` still types `scrollIntoView` as `void`. A lint rule against expression-bodied effect callbacks would catch it.
- **Test (TFFP)**: render the rail with `scrollIntoView` stubbed to return a Promise. Change `b`, and assert the rail re-renders without throwing.
- **Workaround until fixed**: reload after selecting. The URL already holds `b`, and a fresh load runs the effect only once.

## GitHub-style highlights (done, then replaced by thresholds)

Asked for after the viewer showed a rewritten list item as a fully struck-out red line plus a fully green one: highlight like GitHub, the whole changed line in a subtle red or green, and only the words that changed in a brighter one.

- **Toggle**: a "GitHub-style" checkbox, `g`, `?gh` in the URL. Off by default; with it off nothing changes.
- **Edited prose block** (paragraph, item, heading, quote): its old line (subtle red, removed words bright red) above its new line (subtle green, added words bright green). No strikethrough. In split mode each side shows its own line.
- **Removed or added block**: `thrds.versions` pairs neighbors in a run of removed and added blocks for word highlights at a lower bar than pairing as an edit (`WORD_SIMILARITY = 0.2`, the word ratio without the list marker; same kind; in order, maximizing the summed ratio). Both get `words`, their inline diff, which the line shows. A block with no counterpart shows no word highlights, since all of it changed.
- Tables, code, and images draw as before.
- Tests: `test_rewritten_items_pair_for_word_highlights` (Python), "GitHub-style highlights" in `tests/version-view.test.tsx`. Checked in Chrome on a demo session, rendered and split, dark mode.

## Similarity thresholds replace the toggle (done, 2026-12-22)

The checkbox changed three things at once: the colors, merged vs. stacked lines in one column, and how loosely a rewritten line pairs with the old one. Comparing the four combinations on a demo session, the user preferred the background colors, clearly so side by side. Precedent: code diffs (GitHub, GitLab, VS Code, `delta`) stack old above new; prose diffs (GitHub's rich diff for Markdown, Track Changes, Google Docs suggestions, `git diff --word-diff`) merge into one line. For prose, which one reads best depends on how much of the line changed.

- **Colors**: the background style (subtle line background, bright changed words) is the only style, in every layout. Merged lines keep strikethrough on removed words.
- **Per line pair, by similarity `s`** (the word ratio; the engine reports it as `sim` with `scores: true`):
  - `s ≥ merge`, `rendered` only: one merged line, removed words struck through, added words after them.
  - `pair ≤ s < merge`: old line above new line, changed words highlighted. In `split`, each side shows its own line, however similar.
  - `s < pair`: the whole old line and the whole new line, no word highlights.
- **`merge`** is display-only (`render.tsx`'s `MergeAt` context): choices 50–90% and `never`. It starts at 50 because below the engine's own edit threshold (`DEFAULTS.merge`, 0.5, or the containment rule) a pair is a removed and an added block, never an edit. Default **70%**: across five real sessions (174 edited prose blocks), 57% of edits are ≥ 90% similar, 22% 80–90, 6% 70–80, 4% 60–70, 8% 50–60, and a few lower that pair by containment; at 70% 85% of them merge.
- **`pair`** is an engine parameter (`Session({pair})`), so changing it recomputes: choices 10–50%, default 20%. Each value gets its own cached engine session in the page.
- **Controls**: two selects beside the modes, in the URL (`?merge=70&pair=20`, `merge=never`), falling back to localStorage (`thrds-versions-thresholds`), then the defaults. `merge` is disabled outside `rendered`, `pair` in `lines`. The checkbox, `?gh` and `g` are gone.
- **Where**: `ts` `93524bb` (with the page computing diffs itself, `specs/version-viewer.md` Phase 2) and `abfe7d8`; bundle vendored on `py`.
- **Tests**: "highlights: merged or stacked by similarity" in `tests/version-view.test.tsx` (below the threshold stacks; at it merges; split never merges; no `sim` merges unless merging is off; removed/added pairs).
- **Checked** in Chrome on a demo session: a 0.78-similar edit merged at 70%, stacked with `merge=never`; a rewrite stacked with word highlights; `pair` restored from localStorage after a reload without URL params; split, lines and the slack view; no console errors.

## A Slack-like view (optional)

The author wants to see a draft as its readers will see it in Slack, not only as message bodies inside the viewer's frame.

- **A toggle** that's independent of the diff mode, e.g. `view=slack` in the URL, with a key for it.
- **Drawn like Slack's thread UI**:
  - the channel header (`#name`, or the target channel for an unposted draft);
  - the OP in the channel with avatar, display name and time, plus its "N replies" row;
  - the thread pane: the OP, the reply-count divider, then the replies.
  - Slack's fonts, sizes, spacing and colors, in light and dark like Slack's own themes.
- **Narrow viewports** look like Slack's mobile thread view. The author reads drafts on a phone.
- **Changes**: no diff marks by default, with an option for subtle change highlights.
- **Reuse** `plan-view`'s `SlackMessage` / `BlockView` for message bodies. This view adds Slack's surrounding UI (header, avatars, thread pane).
- **Open question: names and avatars.** The viewer is offline and read-only, and the hosted Phase 2 must not need a Slack token. So don't fetch them at view time. Record name and avatar URL in the session at `push` / `pull` (`users.info`), or show a placeholder.

## More ways to draw a revision

"We should have different ways to render/viz the versions." Proposal: two independent axes.

- **How one revision is drawn** (`view`):
  - `compact`: today's rendering.
  - `slack`: the Slack-like view above.
  - `source`: the Markdown as stored.
  - `blocks`: the Block Kit JSON thrds would send for each message. The bugs in `specs/done/live-hardening-test-threads.md` hid here: a list sent as mrkdwn text, and a nested list item after a table flattened to the top level. Showing it makes such bugs easy to spot.
- **How two revisions are compared** (`mode`): `rendered` (inline marks), `split`, `lines`, as today.
- Any `view` combines with any `mode`. For example, `split` with `slack` shows two Slack thread panes side by side.
- On narrow viewports the rail becomes a drawer.

## Checks

CIC each view in each mode, and in DevTools mobile mode at phone width. Also CIC from a second device over the tailnet (`-H`).
