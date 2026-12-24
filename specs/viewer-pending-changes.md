# Version viewer: uncommitted edits and the pending push / promote plans

## Status

Proposed 2026-12-23, from a user's review session: they wanted to review changes in the viewer *before* they reach Slack, and the viewer shows only commits. Not started.

## Context

`slck versions` serves the version viewer over a session's git history (`specs/version-viewer.md`). The page computes everything from `/api/raw` (revisions, trees, blobs) with the TS engine. Two things a reviewer wants to see aren't commits:

1. **Uncommitted edits.** Editing a thread file is the normal way to change a draft, and `push` commits before it syncs. Until then the viewer can't show the edit at all.
2. **What `push` and `promote` would do.** `push -n` and `promote -n` print a plan per thread (SKIP / EDIT / POST / DELETE per message, with diffs) in the terminal. The viewer already renders messages "as Slack would", so it's the better place to read them.

## Requirements

### Phase 1: the working tree as a pseudo-revision

- `/api/raw` adds a revision for the working tree when it differs from `HEAD`: `sha: "WORKTREE"`, `parent: <HEAD sha>`, `time`: now, `author`: the repo's `user.name`, `message: "uncommitted changes"`, `refs: []`. Its tree maps each session file to a blob id from `git hash-object` (no writes to the object store); deleted tracked files are absent, and untracked files count only if they're session files (`NN-slug.md`, `thrds.yml`, `emoji-*`).
- The ETag covers the working tree too (each session file's size and mtime, then hashes for any that changed), so the page's poll picks up an edit within one poll.
- The engine treats it like any revision. The rail shows it first, labeled `uncommitted` instead of a short sha, and selected by default when present (it's what the reviewer is about to push).
- `/api/blob/WORKTREE/<file>` serves the working-tree file.

### Phase 2: the pending plans

- `GET /api/plan?remote=staging` runs `push`'s plan as `push -n` does, for every thread; `GET /api/plan?remote=prod&slug=S` runs `promote -n S`. Both are read-only against Slack (the same dry-run paths the CLI uses, `promote_thread(dry_run=True)` and the staging sync's), and need the session's Slack token in the server's environment, as the CLI does. No token: a 503 saying so, and the page hides the plan controls.
- The response: per thread, its actions in order, each `{type, index, ts, content, prior}` (`prior` for EDIT / DELETE), plus the plan's warnings (e.g. the destructive-actions warning) verbatim.
- The page fetches a plan on demand (a "plan" control per thread, and one for the whole push), never on a poll: each costs several Slack calls. A plan shows as a pseudo-diff, live Slack (`prior`) → what would be sent (`content`), drawn with the same `MessageView` / `SlackMessage` components, each message labeled with its action and `[n]` index.
- A plan is stamped with the revision it was computed from (the working tree's hash, or `HEAD`), and the page marks it stale once that moves.

### Out of scope

- Running `push` or `promote` from the page. The viewer stays read-only; the CLI (or `slck watch`) is where things get sent.
- The hosted viewer (`thrds.oa.dev`): it reads a gist's history and has no working tree or Slack token. Both phases are local-only.

## Acceptance

- Phase 1: editing a thread file shows an `uncommitted` revision within one poll, diffed against `HEAD` in every view; reverting the edit removes it. Tests: `raw_json` with a dirty tree (exact revisions and trees), the ETag changing on an edit, and the viewer's rail label.
- Phase 2: for a fake client, `/api/plan` returns the exact actions `promote -n` prints; the page renders an EDIT as a two-sided diff and a POST as an added message. Checked in Chrome against a real session's `promote -n`.
