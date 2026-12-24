# Version viewer: edit a draft in place, and render mentions by name

## Status

Proposed 2026-12-23, from another session, while the user revised a real Slack draft (staged in a self-DM). It builds on `specs/done/viewer-pending-changes.md` (the working tree as an `uncommitted` revision, and the pending plans in the page).

- The trailing-whitespace fix: done.
- Phase 1 (mentions by name): not started.
- Phase 2 (editing): not started.

## Context

The user wants to work on a draft in one place: messages rendered as Slack shows them, the version history beside them, and ideally the ability to edit right there. `slck versions` with `?view=slack` already does the first two: the rail, the Slack-like thread pane, per-message change bars, and the `uncommitted` revision. Two gaps showed up on that draft:

1. **No editing.** Every change means switching to an editor (or to Slack and `pull`), then back to the viewer. Today's change was a typical one: split one reply into two, so a paragraph becomes its own message and the rest move down.
2. **Mentions show as ids.** `<@U0000001>` renders as `@U0000001`; Slack shows `@Alex Doe`. Channel names already resolve, from `thrds.yml`'s `channel_names`. User mentions don't.

## Requirements

### Phase 1: mentions by name

- Record display names for the users a session's messages mention, beside `channel_names` (e.g. `user_names: {U0000001: Alex Doe}`). Fill it where `channel_names` is filled (`push`), and at `pull` when a pulled message mentions someone new. Use one `users.info` call per new id, and cache it.
- The viewer renders `<@U…>` as `@<display name>`, with Slack's mention styling, in every view that renders mrkdwn (`slack`, `compact`). `source` keeps the raw `<@U…>`. An unknown id falls back to `@U…`, as today.
- Tests: a pulled message mentioning a new user adds exactly one `user_names` entry (fake client); the viewer renders the name for a known id and the id for an unknown one.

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
- **Who can edit:** binding to `127.0.0.1` (the default) allows edits. With `-H <other address>`, edits are off unless `-E/--edit` is passed, since anyone who can reach the port could then write the files.
- **Tests:** `PUT` with a stale `base` returns 409 and leaves the file untouched; a split, a join and a move each produce the exact file text expected (golden strings); the `uncommitted` revision appears after a save.

### Small fix found on the way: trailing whitespace round-trip (done)

`pull` brought in a list item that the user had typed in Slack with a trailing space (`- example.dev `). `push` sent it back, and Slack stored it without the space ("Slack's stored copy differs from what was sent"). From then on, `diff` reported `changed locally — push sends it` until the space was deleted by hand.

The space was dropped by thrds, not Slack: `message_payload` sends a message with a list as `rich_text`, and its list items are trimmed (as Markdown trims a paragraph), while every other line keeps its trailing spaces as written. So the fix trims exactly what the writer trims, on read: a `rich_text_list` item's trailing spaces (`thrds.richtext._list`). Stripping every line on read would have started the same loop for a paragraph whose trailing space round-trips today. Test: a composer list with `example.dev ` adopts as `- example.dev`, an edit elsewhere in the message pushes with no stored-copy note, and `diff` and `push -n` are clean after (`tests/test_self_dm_staging.py`).

A file that already holds such a space (from an earlier pull, or an editor) still differs from Slack's copy after a push of that message; deleting the space by hand settles it, as before.

## Out of scope

- Sending from the page: `push` and `promote` stay in the CLI (or `slck watch`), as `viewer-pending-changes` decided. Phase 2 there (showing the pending plans) pairs well with this: edit in the page, read the plan in the page, push from the terminal.
- The hosted viewer (`thrds.oa.dev`): it has no working tree.
- Rich-text (WYSIWYG) editing: the textarea edits Markdown, the session's source format, and the preview shows the result.

## Open questions (for the user)

- A viewer that isn't tied to one session's cwd: e.g. `thrds ui [DIR]`, listing every session under `DIR` (by `thrds.yml`) with its threads' states, and opening one in the viewer. The user called it "thrds web UI", which may mean this. Worth a follow-up spec if so.
- Whether a "push to staging" button belongs in the page after all, for staging in a self-DM only (it is visible only to the user). The current decision says no.

## Acceptance

- Phase 1: on a real session, the thread pane shows a mentioned user's display name where the draft has `<@U…>`.
- Phase 2: on a demo session, split a reply in the page, see the `uncommitted` revision with one edited and one added message, then `slck push -n` prints the plan expected for that split (edits to the shifted messages, plus a post for the last one). Checked in Chrome, including the 409 path (edit the file in a terminal while the page has the message open).
