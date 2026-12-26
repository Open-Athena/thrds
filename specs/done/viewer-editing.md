# Version viewer: edit a draft in place, and render mentions by name

## Status

Done 2026-12-25 (all four phases, and the trailing-whitespace fix). Proposed 2026-12-23, from another session, while the user revised a real Slack draft (staged in a self-DM). It builds on `specs/done/viewer-pending-changes.md` (the working tree as an `uncommitted` revision, and the pending plans in the page).

- The trailing-whitespace fix: done.
- Phase 1 (mentions by name): done 2026-12-24 (`ts` 4a8f3da), checked live (below).
- Phase 2 (editing): done 2026-12-25 (`ts` 415c323; discarding the local edits, `ts` 5268c92), checked live (below).
- Phase 3 (push to self-DM staging from the page): done 2026-12-24 (`ts` bc34ace), checked live (below).
- Phase 4 (`thrds ui DIR`): done 2026-12-25 (`ts` 4670613), checked live (below).

## Context

The user wants to work on a draft in one place: messages rendered as Slack shows them, the version history beside them, and ideally the ability to edit right there. `slck versions` with `?view=slack` already does the first two: the rail, the Slack-like thread pane, per-message change bars, and the `uncommitted` revision. Two gaps showed up on that draft:

1. **No editing.** Every change means switching to an editor (or to Slack and `pull`), then back to the viewer. Today's change was a typical one: split one reply into two, so a paragraph becomes its own message and the rest move down.
2. **Mentions show as ids.** `<@U0000001>` renders as `@U0000001`; Slack shows `@Alex Doe`. Channel names already resolve, from `thrds.yml`'s `channel_names`. User mentions don't.

## Requirements

### Phase 1: mentions by name

- Record display names for the users a session's messages mention, beside `channel_names` (e.g. `user_names: {U0000001: Alex Doe}`). Fill it where `channel_names` is filled (`push`), and at `pull` when a pulled message mentions someone new. Use one `users.info` call per new id, and cache it.
- The viewer renders `<@U…>` as `@<display name>`, with Slack's mention styling, in every view that renders mrkdwn (`slack`, `compact`). `source` keeps the raw `<@U…>`. An unknown id falls back to `@U…`, as today.
- Tests: a pulled message mentioning a new user adds exactly one `user_names` entry (fake client); the viewer renders the name for a known id and the id for an unknown one.

Built as specified, with these details:

- The name is what Slack shows in a mention: the profile's display name, else the full name, else the username (`thrds.slack.display_name`). `push` and `pull` share one cached `users.info` record per user with the existing author lookup, so naming a pull's authors and its mentions costs one call per person. A failed lookup (a deleted user, a token without `users:read`) leaves the id, and the command goes on.
- The page reads names from the newest revision's `thrds.yml` (the `uncommitted` one when there is one) for every revision, since the cache only grows: `revisionsJson` returns them as `users`, so the hosted viewer gets them too. They reach the shared Slack renderer (`src/plan-view/slack.tsx`) through a `MentionNames` React context, which covers the `slack` and `compact` views and the plan pane.
- Tests: `tests/test_self_dm_staging.py` (`pull` names the users a new reply mentions, one of them unknown; `push` names a draft's; the display-name fallbacks), `tests/versions/spec.test.ts` (`userNames` from the newest revision), `tests/version-view.test.tsx` (a plan's mentions in `slack`, `compact` and `source`).
- Checked live 2026-12-24 on a scratch session staged in the user's self-DM: a draft mentioning the user and a made-up id; `push` recorded only the user's name; the viewer showed `@<name>` and `@U00NOBODY0` in `slack` and `compact`, and the raw `<@U…>` in `source`. The two messages were then deleted (`archive`), and the thread confirmed gone.

### Phase 2: edit messages from the page

Editing writes the session's thread files in the working tree, the same files a person edits in an editor. The page never sends anything to Slack (see Out of scope).

- **Where:** only on the newest revision (the `uncommitted` pseudo-revision, else `HEAD`), in `rendered` mode and the `slack` and `compact` views. Older revisions stay read-only.
- **Edit a message:** click a message (or press `e` on the focused one) to swap its body for a textarea holding its Markdown: the text between that message's `+++` separators in `NN-slug.md`. Save with `cmd+enter` or a button; cancel with `escape`. A live preview under the textarea renders the draft the same way the pane does. Whether that preview comes from a server round-trip (`message_payload`) or the TS port is the implementer's choice.
- **Structure ops** on a message, from a small menu or keys:
  - **Split at cursor:** insert a `+++` boundary at the cursor, so the text after it becomes the next message. This is the operation the user needed today.
  - **Join with next:** remove the boundary.
  - **Add reply after:** insert an empty message, and open it in the editor.
  - **Delete message.**
  - **Move up / down.**
- **Server:** `PUT /api/thread/<file>` with the new file content (or `PATCH` with a message index and new body), plus `base`, the blob id the page loaded. If the file changed on disk since (an editor, an agent, a `pull`), it returns 409 with the current content, and the page reloads that message and says why. On success the file is written atomically, and the next poll shows the change as `uncommitted`.
- **Commits:** saves don't commit. Like editor edits, they accumulate in the working tree until `push` auto-commits (or the user commits). An explicit "checkpoint" button that commits the working tree as an `edit`-kind revision is optional; skip it if it complicates the rail.
- **Who can edit:** binding to `127.0.0.1` (the default) allows edits. With `-H <other address>`, edits are off unless `-e/--edit` is passed, since anyone who can reach the port could then write the files.
- **Tests:** `PUT` with a stale `base` returns 409 and leaves the file untouched; a split, a join and a move each produce the exact file text expected (golden strings); the `uncommitted` revision appears after a save.

Built with these details:

- **Where the edit happens:** in the page, on the file's text (`src/versions/edit.ts`, `applyEdit`), which then `PUT`s the whole file with its `base`. The ops are `set`, `split`, `join`, `insert`, `delete` and `move`; each keeps the file's spacing, frontmatter and delimiters as written, and refuses with a reason rather than write a file `parse_thread` would reject (an empty half, an only message deleted). A message's reactions line stays with it: on a split, with the first half; on a join, the first message's (the second's is dropped, as Slack has no way to merge them).
- **Who may change what:** another person's reply (`+++ @author`) is read-only in the page, as `push` leaves it alone. The OP stays from the default sender (or `op_sender`): moving a reply into its place, or deleting it, is refused when that reply is from another sender profile (`+++ as <sender>`). A new reply is a bare `+++`.
- **Server:** `GET /api/edit` says whether the page may write; `PUT /api/thread/<file>` takes `{content, base}`. Under a lock, it compares `base` with the file's blob id on disk, refusing with 409 and `{content, base}` (both `null` if the file is gone) when they differ. It then parses the content (`parse_thread`), and writes it atomically, keeping the file's mode, returning the new `base`. It refuses a name that isn't a thread file (`NN-slug.md`) and content that doesn't parse (400), and, as `POST /api/push` does, any write when writes are off, from another origin, or not JSON (403, 415).
- **Keeping the page and the file in step:** the bar and click-to-edit appear only while the pane shows the files the page last read (the newest revision, settled, not catching up with a change), and only one editor is open at a time. A save first checks the message's text against what the editor opened on: if the page has since seen it change (a terminal, an agent, a `pull`), it saves nothing, says why, and reopens the editor on the new text. If the file changed in a way the page hasn't seen yet, the server's 409 does the same. Either way, the unsaved text stays in the notice. A change elsewhere in the file doesn't block the save: the edit applies to the new text.
- **Previews:** in `compact`, the draft against the message as it is, marked as `compact` marks a change; in `slack`, as Slack would draw it (`messagePayload`, or why Slack would refuse it).
- **Keys:** `e` edits the current change (`n` / `p`), ⌘↵ saves, esc cancels. No checkpoint button: a save shows as `local edits`, and `push` commits.
- **Discarding (added after the user asked for a reset in the page):** the rail's `local edits` entry has a `discard` that asks once more ("discard them?", for 4 seconds), then writes each edited thread file back as it is in the newest commit, each through the same `PUT` with the blob id the page read. A file changed since keeps its edits, and the page says which. `editFiles` gives each file its `committed` text only when the newest version is the working tree and the file was edited; a thread file the newest commit doesn't have isn't offered, since a `PUT` can't delete it. Changes to other files (`thrds.yml`) aren't touched.
- **Tests:** `tests/versions/edit.test.ts` in `ts` (each op's exact text, reactions and senders, the refusals, the ops each message offers), `tests/version-view-edit.test.tsx` (the bar per message, the editor in place and for a new reply, `editFiles` with each file's committed text, `serverEdits`'s requests and its reading of 200 / 409 / other, `discardEdits`'s writes and what it keeps, the `discard` link only where there are edits), `tests/test_viewer_edit.py` (a save written uncommitted, keeping the mode; a stale `base` refused with what's on disk; bad requests; writes off, another origin, not JSON).
- **Checked live** 2026-12-25, in Chrome. On a demo session: edit, split at the cursor, join, and the `compact` preview. On a scratch session staged in the user's self-DM (`push -n` reads Slack, so it needs one): splitting a reply in the middle showed `local edits` as `[1] added, [2] edited` (the diff pairs the old reply with the longer half), and `push -n` printed `edit [1]`, `edit [2]`, `edit [3]`, `post [4]`. A write the page hadn't seen (a competing `PUT`) got the 409 path; a terminal edit of the open message, once the page had redrawn it, got the page's own refusal; a terminal edit of another message didn't block the save. Add a reply, move, and the two-step delete each wrote the file as expected. `discard` on a demo session's `local edits`: the first click asked, the second put the file back as committed (`git status` clean), and the page went back to following the newest commit.

### Phase 3: push to self-DM staging from the page

The user approved this on 2026-12-24, reversing the earlier "no sending from the page": a self-DM is visible only to its owner, so pushing there is a preview, not a publication.

- **Where:** the plan pane's "push → staging" plan gets a "push" button, only when the session's staging is the token user's self-DM. A session staged in a channel gets no button; `promote` never does.
- **What it sends:** exactly the plan the page shows. `POST /api/push` carries the plan's `revision` and `stamp`; the server re-plans and refuses (409, with the fresh plan) if either differs, so the page never sends something the user didn't read. Otherwise it runs what `slck push` runs, including the auto-commit, and returns the CLI's summary lines.
- **Confirm:** the button asks once ("send N actions to your self-DM?"), as `push` does in a terminal.
- **Who:** as with editing, only when bound to `127.0.0.1`, unless `-e/--edit` is passed.
- **Tests:** a stale `revision` / `stamp` returns 409 and sends nothing (fake client); a channel-staged session has no push capability; a successful push returns the same lines `slck push` prints, and the next plan is empty.

Built with these details:

- **Stale check:** by a `digest` of the plan (what it would send and delete, where; `thrds.plans.plan_digest`), not by `revision` / `stamp`. A fresh plan with a different digest refuses the push, whether the files moved or Slack did. The page already marks a plan stale, and disables the button, when the files move; the digest catches the rest.
- **Self-DM only:** caps' `send` lists `staging` only when the session's staging is the token owner's own self-DM (`sends_to_self_dm`: `staging_kind: dm` and the channel is `self_dm()`), so a DM with someone else, adopted as staging, gets no button.
- **What runs:** `slck push -y -r REMOTE` in its own process, in the session (`versions_view.run_push`), so the commit, the client and the output are the CLI's. `-y`, since the page asked first with the plan's deletions in view.
- **Requests:** `POST /api/push` must be JSON and, if it names an `Origin`, come from the page's own, so another site can't post a form to it. It answers 403 when writes are off, for another origin, or for a remote not in `send`; 409 with the fresh plan when stale; 502 with the CLI's lines when `push` fails.
- **Tests:** `tests/test_plans.py` (a push from the page; a stale digest refused with the fresh plan; refusals when writes are off, from another origin, without JSON, and for a DM that isn't the owner's), `tests/version-view.test.tsx` (the button's states, the outcomes, `serverPlans().push`'s request and its reading of 200 / 409 / other).
- **Checked live** 2026-12-24 on a scratch session in the user's self-DM: staged from the CLI, then edited. The page's plan matched `push -n` (`edit [1]`, `post [2]`), the confirm row read "Send 2 changes to your self-DM", and `send` showed `slck push`'s lines, re-planned to "nothing to send", and Slack held the edited thread. Then, with the plan open, a third reply added in a terminal: the page marked the plan stale and disabled the button, and a push with the old digest got 409 with the fresh plan (`post [3]`). The scratch thread was deleted after.

### Phase 4: `thrds ui [DIR]`

A viewer for every session under `DIR` (default: cwd), found by `thrds.yml`, each listed with its kind, its threads and their states (draft, staged, posted), and opening one in the version viewer.

It's `thrds ui`, not `slck ui`: the viewer already serves every session kind (`versions` is registered under each platform group: `slack`, `discord`, `bsky`, `mastodon`, `capture`), so the list spans platforms. The Slack-only parts (the plan menu, the push button, mentions by name) appear only for Slack sessions.

Built as specified, with these details:

- **Finding sessions** (`thrds/ui.py`'s `find_sessions`): a directory with a `thrds.yml` (or a legacy `thrds.json`) is a session; the walk doesn't enter dot-dirs, `node_modules`, `__pycache__`, or a session's own subdirectories. One that can't open is still listed, with why: not a git repo (no history to show), no commits yet, or a `thrds.yml` that doesn't parse. Walking `~/c` takes ~5 s warm and ~13 s cold, so the server walks in the background at startup and the list fills in as it goes (the page polls while `scanning`); `rescan` (`GET /api/sessions?rescan=1`) walks again.
- **The list** (`GET /api/sessions`, `summary`): each session's path under `DIR`, kind (`platform`), its newest commit (`time`) and newest uncommitted session file (`edited`: the viewer's `local edits`), and either its threads or its one doc. A Slack session's threads come in file order, then any the state has without a file (a dropped one); each has its lifecycle state, the staging-role remotes it's posted to (`staged`), and its link once posted. A one-doc session (capture, Discord, Bluesky, Mastodon, and a Slack session still on the legacy layout) shows its doc, and whether it's posted where the state records that (Discord, Mastodon). Sorted by most recent activity (the later of the two times). The page (`src/version-view/sessions.tsx`, served as `sessions.html`) filters by words matched against path, kind, doc and thread slugs (`/` focuses it).
- **Serving each session**: one server, one `Site` per session opened (`thrds.versions_view`: the endpoints `slck versions` serves at `/`, refactored out of its single-session handler), under `/s/<path>/`. A request finds its session by the longest known path prefix, decoding each segment, so paths with spaces or `#` work; `/s/<path>` redirects to `/s/<path>/`. The page reads its API at its own directory (`pageBase`: `""` at `/`, `/s/<path>` here), so the one bundle serves both, and the rail gets a `← sessions` link under `thrds ui`.
- **Tokens:** a session's plans and pushes run in its own environment (`session_env`: `direnv export json` in its directory, applied to the server's), so one server reaches each session's workspace, as `slck` run there would. Without direnv, or with an `.envrc` it refuses, the server's environment (and the reason on stderr). Edits need no token.
- **Writes** follow `slck versions`: allowed on localhost, else only with `-e`. Default port 3080 (`slck versions`' 3079, plus one).
- Tests: `tests/test_ui.py` (what the walk finds and skips; a Slack session's summary, with a posted, a staged, a new and a dropped thread and an uncommitted file; one-doc kinds and the sessions that can't open; the list, a session's page, its redirect, its raw history and an edit under `/s/<path>/`, and a plan reading the session's own environment; a rescan; `session_env`'s direnv cases), `tests/version-view-sessions.test.tsx` (`pageBase`, `sessionHref`, the filter, each kind of row's markup).
- Checked live 2026-12-25: `thrds ui ~/c` found 31 sessions (27 Slack, 3 capture, 1 Discord; one listed as not a git repo), walking in ~11 s and summarizing in 0.3 s. In Chrome on a server over the project's scratch sessions (`thrds ui -e -H <tailnet ip> tmp`): the list, opening a session by its row (its viewer, with `local edits` and `discard`), images under `/s/`, `rescan`, and `← sessions` back; phone width (Playwright, Pixel 7, dark) and desktop screenshots. With no token in the server's environment, a session under an org dir got its plan caps through its `.envrc`; the scratch sessions, whose `.envrc` has none, answered 503 and showed no plan menu. `slck versions` on another session was unchanged (no back link).

### Small fix found on the way: trailing whitespace round-trip (done)

`pull` brought in a list item that the user had typed in Slack with a trailing space (`- example.dev `). `push` sent it back, and Slack stored it without the space ("Slack's stored copy differs from what was sent"). From then on, `diff` reported `changed locally — push sends it` until the space was deleted by hand.

The space was dropped by thrds, not Slack: `message_payload` sends a message with a list as `rich_text`, and its list items are trimmed (as Markdown trims a paragraph), while every other line keeps its trailing spaces as written. So the fix trims exactly what the writer trims, on read: a `rich_text_list` item's trailing spaces (`thrds.richtext._list`). Stripping every line on read would have started the same loop for a paragraph whose trailing space round-trips today. Test: a composer list with `example.dev ` adopts as `- example.dev`, an edit elsewhere in the message pushes with no stored-copy note, and `diff` and `push -n` are clean after (`tests/test_self_dm_staging.py`).

A file that already holds such a space (from an earlier pull, or an editor) still differs from Slack's copy after a push of that message; deleting the space by hand settles it, as before.

## Out of scope

- Sending anywhere but the self-DM: pushing to a channel-staged session, and `promote`, stay in the CLI (or `slck watch`).
- The hosted viewer (`thrds.oa.dev`): it has no working tree.
- Rich-text (WYSIWYG) editing: the textarea edits Markdown, the session's source format, and the preview shows the result.

## Acceptance

- Phase 1: on a real session, the thread pane shows a mentioned user's display name where the draft has `<@U…>`.
- Phase 2: on a demo session, split a reply in the page, see the `uncommitted` revision with one edited and one added message, then `slck push -n` prints the plan expected for that split (edits to the shifted messages, plus a post for the last one). Checked in Chrome, including the 409 path (edit the file in a terminal while the page has the message open).
- Phase 3: on a self-DM-staged scratch session, edit a file, push from the page, and see the self-DM match the plan; then edit the file again with the plan open, and see the push refused as stale. Checked in Chrome.
- Phase 4: `thrds ui ~/c` lists the sessions found, and opening one shows its viewer. Checked in Chrome.
