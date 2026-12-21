# Version viewer: a Slack-like view, and more ways to draw a revision

Follows `specs/version-viewer.md` (Phase 1 done). Found while using the viewer on a real draft, from a laptop and a phone.

## Status

- **Done**: `-H/--host` (below), and the revision-switch crash (`ts` `e294609`, bundle vendored on `py`; checked in Chrome 159 on a demo session: switching revisions keeps the page, no console errors).
- **Not started**: the Slack-like view, the other ways to draw a revision, and intra-line highlights (below).

- **`slck versions -H/--host`** (default `127.0.0.1`) binds another address, e.g. the laptop's tailnet IP, so a phone on the tailnet can open the viewer. Test: `test_serve_binds_the_host_given`.
- `versions_cli.err` is now a plain function. The old `partial(print, file=sys.stderr)` captured stderr at import, so CliRunner's `r.stderr` never saw it: the trap `cli.err`'s docstring describes.

## Bug: selecting a revision blanks the page (fixed)

- **Repro**: `slck versions` in Chrome 159, then click any rail row other than the selected one. The page goes blank. The console shows `TypeError: c is not a function`, thrown from React's effect cleanup (`commitHookEffectListUnmount`).
- **Root cause**: `src/version-view/main.tsx:82` is `useEffect(() => selected.current?.scrollIntoView({ block: "nearest" }), [b])`. The arrow returns `scrollIntoView`'s result. Chrome 159's `scrollIntoView` returns a Promise: in the page, `Object.prototype.toString.call(document.body.scrollIntoView())` gives `[object Promise]`. React keeps that as the effect's cleanup, then calls it when `b` changes.
- **Fix**: give the effect a block body. It's the only expression-bodied `useEffect` in `src/` on `ts`. TypeScript can't catch this, because `lib.dom` still types `scrollIntoView` as `void`. A lint rule against expression-bodied effect callbacks would catch it.
- **Test (TFFP)**: render the rail with `scrollIntoView` stubbed to return a Promise. Change `b`, and assert the rail re-renders without throwing.
- **Workaround until fixed**: reload after selecting. The URL already holds `b`, and a fresh load runs the effect only once.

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
  - `blocks`: the Block Kit JSON thrds would send for each message. The bugs in `specs/live-hardening-test-threads.md` hid here: a list sent as mrkdwn text, and a nested list item after a table flattened to the top level. Showing it makes such bugs easy to spot.
- **How two revisions are compared** (`mode`): `rendered` (inline marks), `split`, `lines`, as today.
- Any `view` combines with any `mode`. For example, `split` with `slack` shows two Slack thread panes side by side.
- On narrow viewports the rail becomes a drawer.

## Checks

CIC each view in each mode, and in DevTools mobile mode at phone width. Also CIC from a second device over the tailnet (`-H`).
