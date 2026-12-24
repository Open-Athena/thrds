# Version viewer: uncommitted edits and the pending push / promote plans

## Status

Proposed 2026-12-23, from a user's review session: they wanted to review changes in the viewer *before* they reach Slack, and the viewer shows only commits.

Done 2026-12-23.

- Phase 1: `ts` 8c85e84, vendored on `py`.
- Phase 2: `ts` acc522c, vendored on `py`, with `thrds/plans.py`.

## Context

`slck versions` serves the version viewer over a session's git history (`specs/version-viewer.md`). The page computes everything from `/api/raw` (revisions, trees, blobs) with the TS engine. Two things a reviewer wants to see aren't commits:

1. **Uncommitted edits.** Editing a thread file is the normal way to change a draft, and `push` commits before it syncs. Until then the viewer can't show the edit at all.
2. **What `push` and `promote` would do.** `push -n` and `promote -n` print a plan per thread (SKIP / EDIT / POST / DELETE per message, with diffs) in the terminal. The viewer already renders messages "as Slack would", so it's the better place to read them.

## Requirements

### Phase 1: the working tree as a pseudo-revision

- `/api/raw` adds a revision for the working tree when its files differ from `HEAD`'s (`thrds.versions.worktree`): `sha: "WORKTREE"`, `parent: <HEAD sha>`, `time`: the newest change's mtime (the directory's, for a deletion), `author`: the repo's `user.name`, `message: "uncommitted changes"`, `refs: []`, and `stamp`, a hash of its files.
- Which files: what `git status` reports at the repo's root (session repos are flat), staged or not, since it's the working tree and not the index; untracked files count only if they're session files (`NN-slug.md`, `thrds.yml`, `emoji-*`). Deleted tracked files are absent. A change staged and then undone on disk is no change. `git --no-optional-locks status`, so the poll never takes the index lock while `slck` commits.
- Blob ids are `git hash-object`'s, computed in-process from the bytes read (no filters: session repos have none), so an id never names content it wasn't computed from, and nothing is written to the object store.
- The ETag covers the working tree too (its `stamp`), so the page's 2s poll picks up an edit on the next poll.
- The engine treats it like any revision, except that `HEAD` still resolves to the newest commit. `revLabel` reads it as `uncommitted` in the rail (amber, italic), the range, split heads and history. Without `b` the page follows the newest revision, so it's selected when present; the badge reads `following working tree`.
- Its sha stays put while its files change, so the page drops every query keyed by `WORKTREE` when its `stamp` moves. A `b=WORKTREE` with no working tree (committed or reverted) shows the newest revision, and the URL keeps it, so the next edit shows again.
- `/api/blob/WORKTREE/<file>` serves the file on disk, if it's a session file or one `HEAD` tracks, uncached.

### Phase 2: the pending plans

- `GET /api/plan?remote=R` plans `push` to a staging-role remote `R`, every thread, as `push -n` does; `GET /api/plan?remote=prod&slug=S` plans `promote S`, as `promote -n S` does (`thrds.plans.plan_json`). Both run the CLI's own dry-run paths (`sync_threads_staging` / `promote_thread` with `dry_run=True`, after the same setup, now factored out of `cli.py` as `_staging_setup` and `_promote_draft`): read-only against Slack, and no file is written (a chrome line in a file is read as a target, as `push -n` reads it). They need the session's Slack token in the server's environment, as the CLI does. No token: a 503 saying so. A plan the CLI would refuse (an unknown remote, a promote with no slug or no target, a legacy session) is a 400 with the CLI's message; a Slack failure is a 502.
- `GET /api/plan` with no `remote`: what can be planned, `{push: [staging-role remotes], promote: [threads with a target]}` (`caps_json`), or the 503. The page shows its `plan…` menu only when this answers.
- The response: `kind` (`push` / `promote`), `remote`, `channel`, `revision` (`WORKTREE` or `HEAD`'s sha, taken before planning) and `stamp`; per thread, its `slug`, `file`, root `ts` and actions, each `{type, index, ts, content, prior}` (`prior` for EDIT / DELETE; a REACT adds `add` / `remove`), in the order the sync runs them (deletes first); `deleted`, the threads a push would delete whole; `warnings`, verbatim (a push deleting from staging thrds didn't create lists what `push` would ask about; a promote touching existing messages warns as `promote` does); and `notes` (targets read from chrome lines; a promote's destination, and whether it's already posted).
- The page asks for a plan only from the bar's `plan…` menu (`push → <remote>`, `promote <slug>`), never on a poll. The engine's `planJson` makes it drawable: actions in message order, each with its sides as `messagesJson` gives messages (payloads, emoji) and their word diff as `history` gives one. `PlanPane` draws it in place of the diff, in the current view: in `slack`, what Slack has now (left) beside what would be sent (right) with `SlackMessage`; in `source` / `blocks`, the same with `Card`; in `compact`, one `MessageView` diff per action. Each action is labeled with its type and `[n]` index (and ts); unchanged messages are folded behind an `N unchanged` toggle. Escape or `close` returns to the diff.
- The page marks a plan stale (`stale: the files changed since`) once the newest revision's sha or stamp moves past the plan's; `refresh` asks again.

### Out of scope

- Running `push` or `promote` from the page. The viewer stays read-only; the CLI (or `slck watch`) is where things get sent.
- The hosted viewer (`thrds.oa.dev`): it reads a gist's history and has no working tree or Slack token. Both phases are local-only.

## Acceptance

- Phase 1 (done): editing a thread file shows an `uncommitted` revision within one poll, diffed against `HEAD` in every view; reverting the edit removes it. Tests: `raw_json` with a dirty tree (exact revisions and trees), the cases that are no change, the ETag over an edit and its revert, `/api/blob/WORKTREE`, the engine's resolution and history, and the rail's label. Checked in Chrome on a scratch session: an edit, a second edit, and a revert with `b=WORKTREE` pinned.
- Phase 2 (done): against `FakeWorkspace` (a real `SlackClient` over an in-memory Slack), a push plan is exactly `push -n`'s list and a promote plan exactly what `promote -n` prints, with no writes to Slack or to the files; the self-DM deletion warning; `/api/plan`'s capabilities, revision stamps and 400s; the 503 without a token. The page draws an EDIT with both sides and a POST as an added message (`slack`), and each as one diff (`compact`). Checked in Chrome on a scratch session staged in a self-DM: the live push plan beside `push -n` (`edit [1]`, `post [3]`), the stale mark after another edit, refresh, and the compact view; its test messages deleted after. The promote plan was checked against `FakeWorkspace` only (a live one posts a second copy somewhere).
