# Version viewer: uncommitted edits and the pending push / promote plans

## Status

Proposed 2026-12-23, from a user's review session: they wanted to review changes in the viewer *before* they reach Slack, and the viewer shows only commits.

- Phase 1: done (`ts` 8c85e84, vendored on `py`).
- Phase 2: not started.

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

- `GET /api/plan?remote=staging` runs `push`'s plan as `push -n` does, for every thread; `GET /api/plan?remote=prod&slug=S` runs `promote -n S`. Both are read-only against Slack (the same dry-run paths the CLI uses, `promote_thread(dry_run=True)` and the staging sync's), and need the session's Slack token in the server's environment, as the CLI does. No token: a 503 saying so, and the page hides the plan controls.
- The response: per thread, its actions in order, each `{type, index, ts, content, prior}` (`prior` for EDIT / DELETE), plus the plan's warnings (e.g. the destructive-actions warning) verbatim.
- The page fetches a plan on demand (a "plan" control per thread, and one for the whole push), never on a poll: each costs several Slack calls. A plan shows as a pseudo-diff, live Slack (`prior`) → what would be sent (`content`), drawn with the same `MessageView` / `SlackMessage` components, each message labeled with its action and `[n]` index.
- A plan is stamped with the revision it was computed from (the working tree's hash, or `HEAD`), and the page marks it stale once that moves.

### Out of scope

- Running `push` or `promote` from the page. The viewer stays read-only; the CLI (or `slck watch`) is where things get sent.
- The hosted viewer (`thrds.oa.dev`): it reads a gist's history and has no working tree or Slack token. Both phases are local-only.

## Acceptance

- Phase 1 (done): editing a thread file shows an `uncommitted` revision within one poll, diffed against `HEAD` in every view; reverting the edit removes it. Tests: `raw_json` with a dirty tree (exact revisions and trees), the cases that are no change, the ETag over an edit and its revert, `/api/blob/WORKTREE`, the engine's resolution and history, and the rail's label. Checked in Chrome on a scratch session: an edit, a second edit, and a revert with `b=WORKTREE` pinned.
- Phase 2: for a fake client, `/api/plan` returns the exact actions `promote -n` prints; the page renders an EDIT as a two-sided diff and a POST as an added message. Checked in Chrome against a real session's `promote -n`.
