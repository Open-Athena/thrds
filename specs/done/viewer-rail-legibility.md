# The viewer's rail says what each version is

The version viewer's rail (its list of revisions, `src/version-view/main.tsx`'s `Rail` on `ts`) speaks git and thrds internals. From review on a real draft session (2026-12-24), in the user's words:

> what "uncommitted changes" are there? What do the EDIT, HEAD, g/main, PUSH, and PULL flairs/badges mean? "thrds: push staging" is not a useful msg. this version history should be more intuitive and useful, what is it telling me?

What a reader had to have explained, and the fix for each, numbered as reported:

1. **Titles are commit subjects**, so most read `thrds: push staging` / `thrds: pull staging`; an agent's commit with no useful subject read `1 thread: <slug>` (the engine's `summary`).
2. **Badges are insider words**: `PUSH`, `PULL`, `EDIT`, `INIT`, `HEAD`, `g/main` (the gist mirror's branch), `staging`, `upstream`. None says what it means.
3. **`uncommitted`** read "no content changes": its only difference was one trailing space, with whitespace off.
4. **Bookkeeping commits** take entries of their own: two `init`s, a "no content changes", a "state – → draft".
5. **Pairing**: a pull where Slack's reply [1] was rewritten read "+2 messages, -1 message" (one rewrite plus one new message). The thread was adopted (`slck adopt --staging`), so `thrds.yml` records only its root's ts (`remotes.staging.ts`), no `msg_ts`, and the engine paired by similarity, which a rewrite fails.
6. **The diff's header** reads `<sha>..<sha>  thrds: push staging`.
7. **The hint** "click: compare with parent · shift-click: compare from" is jargon.
8. **Relative times** should give the absolute time on hover. The rail's already do (a `Tip`); the header's and the history pane's should too.

## Design

### Each entry: what happened, then what changed

```
[to Slack · staging]  2h ago                       ← badge(s), time
Sent to staging: [1] edited, [3] added             ← title
"…the cluster ran 1,345 GPU-hours"                 ← the first change's words
```

- **Title** = the action (from the kind, below) + what changed, from the revision's diff (the timeline computes it already, for `summary`): each changed message as its label and op (`[1] edited`, `[3] added`, `[2] removed`, `[4] moved`), in thread order, the first three, then "+N more". With more than one thread changed, each message is prefixed by its thread's slug (`alpha [1] edited · beta [2] added`); a thread added whole is `+beta (3 messages)`, one removed `-beta`, a rename `alpha → alpha2`.
- A revision that only adds threads (a draft's first commit): "Draft created: 4 messages" (one thread), "Draft created: 2 threads, 6 messages".
- **Snippet**: the first changed message's words, ~60 characters, rendered plain (no mrkdwn): an edit's first inserted run (with "…" either side when cut), an added message's start, a removed one's start struck.
- **The commit subject**, when it isn't a `thrds: <verb>` subject (an agent's or the user's own message), shows as a muted line under the title. A `thrds:` subject shows on the title's hover, for the curious.

### Kinds: what happened, in words, with a tip

| kind (`thrds: <verb>`) | badge | action in the title | tip |
|---|---|---|---|
| `push <target>` | to Slack · staging | Sent to staging | "Sent to Slack: this version's messages were posted or edited in staging (your self-DM, where drafts wait)." (`prod`: "…in the thread's channel.") |
| `pull …` | from Slack · staging | Pulled from Slack | "Read back from Slack: what changed there since the last push or pull (edits, replies, reactions)." |
| `fetch <name>` | from Slack (record) | Recorded Slack's state | "Recorded what Slack shows, without changing the draft." |
| (any other subject) | local edit | Edited | "A change to the draft's files, made here (by you or an agent), not by thrds." |
| `init` | created | Created | "The session was created." |
| `migrate` | reorganized | Split into thread files | "One file per thread; the messages are unchanged." |
| `promote <slug> → <channel>` | posted | Posted to #channel | "Posted from the draft to its channel." (the channel's name from `channel_names`) |
| `adopt …` | adopted | Adopted from Slack | "An existing Slack thread was taken into the session." |
| `reorder`, `drop`, `reopen`, `archive`, `capture` | reordered, dropped, reopened, archived, captured | same | one line each |
| other `thrds: x` | thrds | the subject | "A thrds command." |

### Refs: sync state, not git names

- `HEAD`: no badge. The newest commit is the top entry (or the one under the working tree's).
- The gist mirror's branch (`<gist_remote>/<branch>`; `gist_remote` from `thrds.yml`, default `g`): **gist ✓** on the entry it points at; tip "The gist mirror (shared link) has this version." When it isn't on the newest commit, the rail's head says "gist: N versions behind".
- `staging`, `prod` (`refs/remotes/<name>`, what Slack last showed): the rail's head says **staging matches** (the newest version's messages equal the `staging` snapshot's) or **staging differs: [1] edited, …** (the same change list, newest vs. the snapshot), with a tip saying what staging is and when it was last read. The snapshot is often not in HEAD's history (`commit-tree` on the previous snapshot), so this is a diff against the ref's sha, which the API resolves. An entry the ref points at, when it's in the history, gets a quiet "in staging" badge.
- `upstream` (the union of staging and prod): no badge; it's the merge base for `pull`, nothing a reader needs.
- Other branches and tags keep their names.

### The working tree

- Labeled **local edits, not pushed** (tip: "Changes to the draft's files not yet committed; `push` sends them.").
- When its diff is empty with whitespace off but its files differ, it reads **whitespace only** and is dimmed; with whitespace on it diffs as now.

### Bookkeeping

An entry whose diff changes no message (no thread or message added, removed, edited, moved or renamed: `no content changes`, state or target events only, a layout change) is bookkeeping. The rail hides those by default, with "N bookkeeping versions hidden · show" in its head (`?all`, persisted like `merge`). The entries `a` and `b` point at always show. Hiding changes no diff: "compare with parent" stays the git parent, and a hidden entry's messages equal its parent's, so the entry above it shows the same message changes either way.

### The header and the hint

- `b` with `a` its parent: "**Sent to staging**, 2h ago · vs. the version before" (`b`'s title as above). `a` and `b` apart: "**Edited**, 2h ago · vs. **Created**, yesterday". Shas and full subjects in a tip on each title; times as in the rail.
- Hint: "Click a version to see what it changed; shift-click another to compare the two. `?`: keys".

### Pairing adopted threads (Python)

`adopt --staging` records the root's ts only. `push` and `pull` should keep `remotes.staging.msg_ts` for adopted threads as they do for threads they posted: every message's ts, in order, from what they just read or wrote. The engine already pairs by `msg_ts` (`session.ts`'s `ids`), so a rewrite of the same Slack message then reads "[1] edited", and with this spec's titles "Pulled from Slack: [1] edited, [5] added".

## Built (phase 1, `ts` c235cc0, fixes in 70fb246)

As designed above, with these settled while building it:

- **A push's changes are what it sent.** A push commit usually carries only `thrds.yml` (the edits were committed before it), so against its parent it reads "no content changes". The timeline gives a push `since`: the last sync with its target along its first-parent line (a `push` or `pull` of it, or an `adopt`), or the empty tree for a first push, and takes its `changes` against that. Clicking it compares with `since` too, so the title and the diff agree; the header says "vs. the last sync with staging" ("vs. nothing (the first push sent it all)" for a first). `Session.resolve` takes the empty tree for this.
- **Rewrites.** A message removed and one added at the same place read as one `rewrite` ("[1] rewritten").
- **Snippets** are the first change that adds words (an added message's opening, an edit's first added run), else the first that removes, with ~20 characters of unchanged words either side: "Weekly usage: 1,**345** GPU-hours across 57…". Their words read as Slack shows them: a mention `@name` (`user_names`, else the id), a channel `#id`, `@here`. (Checked on a real session: a version that dropped a mention from one reply and added another showed the drop, as the mention's JSON.)
- **Whitespace only** is a version that changed no message whose files differ only in whitespace, compared as text: a trailing space the parser drops before the diff sees it counts too (on a real session, one read "Local edits: no message changes"). The working tree reads "Whitespace only", a commit "Edited — whitespace only".
- **The header's change line** shows only when the comparison isn't the rail's own pick (the selected entry's title says it then), in the rail's wording.
- **A pull that changed no message** (it recorded only ids or names) reads "Pulled from Slack: no message changes" (`ts` 22f4882).
- **Bookkeeping** is a version that changed no message and isn't an event in Slack: `push`, `pull`, `promote`, `adopt`, `archive`, `drop`, `reopen` and `capture` always show (a promote changes only state, and is the thread's posting). `fetch` records (snapshots of what Slack showed, merged by `pull`) always hide: the pull says what they brought. Its title uses a dash: "Edited — digest: state – → draft".
- **The gist branch** ("gist ✓") came into phase 1: the response names the gist mirror's remote (`thrds.yml`'s `gist_remote`, default `g`, when there's a `gist_id`). "N versions behind" and "staging matches / differs" came in phase 2.
- **Kind badges** are lower case now ("to Slack · staging"), not upper.

## Built (phase 2, `ts` 81105fb)

- **The data.** `/api/raw` sends `remotes`: each tracking ref (`refs/remotes/<name>`) with its commit and committer time, in or out of `HEAD`'s history, and `staging`'s and `prod`'s trees in `trees`. Its ETag covers them, since a fetch can move a snapshot ref with no new commit. The engine's `Session.sync()` (`/api/revisions`' `sync`) computes the rest; Python serves only the refs.
- **Comparing with a snapshot.** A snapshot holds only thread files (no `thrds.yml`, no images), and often isn't in `HEAD`'s history. So the comparison base is the newest version's tree (the working tree's, if it differs) with the snapshot's copy of each thread the remote holds swapped in, or that thread's file removed when the remote hasn't got it. Staging holds the unposted threads (`draft`, `ready`), prod the posted; a posted thread's frozen copy in staging isn't compared. The newest `thrds.yml` pairs messages by `msg_ts`, as a push would: the snapshot and its `msg_ts` are written by the same push or pull, so their counts agree.
- **The head line**: "staging matches · prod differs: [0] edited · gist: 1 version behind", each item with a tip: what the remote is, when thrds last saw it change (the snapshot commit's time: a snapshot only moves when its content does), and that a push would send the changes. Nothing for a gist with the newest commit: its entry's "gist ✓" says so. "gist: not in this history" when its branch isn't on `HEAD`'s first-parent line.
- **Spacing** (`ts` 22f4882): a snapshot that differs from the newest version only in whitespace (a trailing space the parser drops before the diff sees it) reads "staging: spacing differs", not "staging matches", since `slck diff` compares text exactly and called it a change.
- **Not done**: clicking "staging differs" to see that diff in the main pane (the comparison base isn't a commit the URL can name).

## Built (phase 3, `py`)

- **Staging never recorded `msg_ts`, for any thread**, not just adopted ones (checked across real sessions: only prod pointers had them), so every staging thread paired by similarity. Now a staging push records each message's ts as it wrote them (`SyncResult.message_ids`, as prod does), and a pull and `adopt -s` (and a thread a pull adopts) what they read: `_pull_thread_docmessages` keeps each read thread's own messages' ts (`SlackClient.read_own_ts`), and `record_staging_msg_ts` copies them into the staging pointers. Prod's `msg_ts` is untouched: it's the whitelist of our messages in shared threads, which a pull mustn't widen.
- Adopting records them too, so the first pull after an adopt already pairs (a diff needs ids on both sides).
- What else reads a staging pointer's `msg_ts`: nothing that acts. `_record_others_reactions` runs for prod only, and the prod-role pull filter isn't staging's.
- Tests: `test_self_dm_staging.py` runs adopt → push → pull against the in-memory workspace, and checks that a reply rewritten in Slack past likeness reads "[1] edited" in the engine's timeline (it read "rewrite").

## Phases

1. **Viewer (`ts`)**, done: titles, snippets, kind badges and tips, `HEAD`/`upstream` dropped, the working tree's label and whitespace-only state, bookkeeping hidden, the header and hint, times on hover. The timeline API gains, per revision, its change list (structured, beside `summary`) and whether its trees differ beyond whitespace.
2. **Sync state (`ts` + `py`)**, done: `gist ✓` / "N behind", "staging matches / differs". `slck versions`' `/api/revisions` adds the gist remote's name and the `staging` / `prod` refs' shas (even when outside HEAD's history).
3. **Adopted threads' `msg_ts` (`py`)**, done (every staging thread's, it turned out): `push` / `pull` record them; a test that a pulled rewrite of an adopted thread's reply reads as an edit.

Tests per phase: the rail read back as text (badges, title, snippet per entry), as `plan-view.test.tsx` reads threads; the engine's change list in `spec.test.ts`; phase 3 in `test_versions.py` with `build_demo`-style sessions.
