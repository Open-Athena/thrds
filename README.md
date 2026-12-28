# thrds

Declarative thread sync for Slack, Discord, Bluesky, Mastodon, and GitHub (PRs/issues).

Two layers:

- **[CLI](#cli)** — draft threads/posts/PRs as local markdown, one session per doc in a private git repo mirrored to a secret gist, then sync or publish per platform: [`thrds slack`](#slack--thrds-slack--slck) (a.k.a. `slck`), [`thrds github`](#github--thrds-github--ghpr) (a.k.a. `ghpr`), [`thrds discord`](#discord--thrds-discord), [`thrds bsky`](#bluesky--thrds-bsky), [`thrds mastodon`](#mastodon--thrds-mastodon), [`thrds capture`](#capture--thrds-capture).
- **[Library](#library)** — `SlackClient` / `DiscordClient` / `BskyClient` / `MastodonClient` take a desired thread state (list of message contents), diff against existing messages, and apply minimal edits/posts/deletes to converge.

[![The version viewer on a made-up session: its versions listed on the left, and one revision's changes on the right, each changed word, removed message and added message marked][versions-edit]][demo-edit]

*A [made-up session][demo] in the hosted version viewer: a weekly digest drafted, staged in a Slack self-DM, revised, and pulled back with a reply ([more](#history--slck-versions)).*

> A TypeScript port (Slack subset) lives on the [`ts` branch][ts-branch], published on npm as [`@open-athena/thrds`][npm]; both share `tests/fixtures/sync.json` as the cross-language contract for the sync algorithm.

## Install

```bash
pip install thrds            # Core (zero deps); installs `thrds`, `slck`, `ghpr`
pip install thrds[bsky]      # + Bluesky (atproto)
```

Slack, Discord, and Mastodon clients use only the stdlib (`urllib`; no `curl`, no extra deps — `[bsky]` is the only extra with a dependency). Mastodon's `[mastodon]` extra exists for symmetry but pulls nothing in.

## CLI

One session per `.md` file, living in `<git-root-or-cwd>/<platform>/<slug>/` with its own private git repo and (by default) a secret gist mirror. Every state-mutating verb auto-commits and pushes to the gist, so the doc's iteration history is the artifact you keep.

The Slack and GitHub groups share one sync model, borrowed wholesale from git: a remote-tracking ref per remote under `refs/remotes/<name>`, `fetch` to observe it, `pull -m rebase|merge|overwrite` to reconcile, and a `push` that refuses a non-fast-forward. Discord, Bluesky and Mastodon don't have `fetch` / `pull` yet. See [`specs/remotes-model.md`](specs/remotes-model.md).

Each session's `platform` is stamped into `thrds.yml` at init and guarded on every verb — `thrds slack push` inside a capture session errors immediately rather than failing halfway.

### Slack — `thrds slack` / `slck`

Draft multi-thread Slack posts locally, sync to a staging private channel, promote each thread to its real prod destination. `slck` *is* the `thrds slack` group (same click group object), so every verb, flag, and help string is shared.

```bash
slck init draft.md                     # scaffold session dir + gist mirror
slck init -s dm draft.md               # same, but stage in your self-DM rather than a new private channel
slck init -f <thread link> launch      # start from a thread you drafted by hand (it becomes 01-launch.md)
slck migrate [-s <slug>]               # split the doc into per-thread NN-slug.md files (-s names its preamble's thread)
slck adopt -s -c <ch> -t <ts> <slug>   # take an existing thread as <slug>'s staging copy
slck adopt -r <ts|link> <slug>         # take a reply you typed by hand in <slug>'s posted thread as one of <slug>'s
slck push [-r <remote>]                # commit, then sync every thread to staging (refuses if it moved; -f)
slck pull                              # fetch + reconcile; local commits survive (-m rebase|merge|overwrite)
slck fetch [staging|prod]...           # record Slack's state in staging/prod/upstream refs (default: all)
slck diff [<slug>]                     # local vs. Slack per thread; classified once fetched
slck status                            # per-thread state, destination, permalink, others' reactions
slck promote cw-mpu                    # post ONE thread to its target (plan + confirm; re-promotes gated; moves a retargeted one)
slck retarget cw-mpu '#marin-alerts'   # aim a thread elsewhere (a channel, or a link to a thread to reply into)
slck watch                             # act on 🟢 / 🔴 and `@thrds push|retarget|archive` in staging (confirms here)
slck drop cw-summary                   # mark a thread abandoned without posting
slck reopen cw-mpu                     # un-finalize a posted/dropped thread
slck reorder                           # renumber thread files to a gapless 01..NN
slck archive                           # archive staging (once all threads are terminal)
slck list-sessions #foo                # what thrds sessions exist in #foo
slck recover -i <sid> #foo             # rebuild a lost session from Slack metadata
slck replay [-n]                       # rewrite a pre-migrate session's *git history* to per-thread files
```

**One file per thread.** A session directory holds `01-slug.md`, `02-slug.md`, … — one Slack thread each (`+++` separates replies *within* a thread), so per-file git history reads as "*this message* went v2→v3" rather than "the doc changed". `migrate` converts a whole-doc session's working tree; `replay` converts its git history too (verifying every rewritten commit round-trips before writing, to branch `per-thread`, never force-pushing). `reorder` renumbers files gaplessly — `thrds.yml` is keyed by slug, so targets and posted timestamps follow their thread, and `git log --follow` survives the rename.

**Destination is a property of the thread, not the session.** Each thread records its own `{channel, thread_ts?}` target in `thrds.yml` (session-level `prod_channel` is just the default). No `thread_ts` → post a new top-level message; with one → the thread's messages go in as replies — so "draft a reply to someone else's post" and "batch six messages into one channel" are the same mechanism.

**Per-message sender in the doc.** A message can post under a custom display name + avatar — the [`+++ as <name>` / `op_sender` syntax](#platform-capabilities) shared with Discord. Name each profile once in frontmatter (`sender.<name>.name` / `.avatar`), reference it from the OP via `op_sender:` and from a reply on its `+++ as <name>` delimiter; `push` and `promote` post each message under its profile (Slack does this natively via `chat.postMessage` under one token, including the OP; Discord can carry an OP sender too, but only via its webhook transport — the OP is webhook-posted and the bot threads off it). Needs an `xoxb-` bot token — Slack ignores sender customization on user tokens. This is the versioned counterpart to the programmatic `Msg(content, username=, icon_url=)` API; a sender-free doc pushes exactly as before.

**Staging-only chrome.** Staged messages carry one extra line — where the draft is aimed, what it became once posted, and which gist file it is:

```
→ #oa-amazon-trainium · 01-mfu.md
→ (#marin-alerts) · 02-cw-summary.md      # arrow links to the message being replied to
✅ posted in #marin-alerts ↗ · 02-cw-summary.md   # posted: one link, to our posted thread
```

It's also an *input*: edit the line in Slack and the next `pull` acts on it —

| write | effect |
| --- | --- |
| `→ #some-channel` | retarget the thread |
| `→ <paste a channel link>` | same |
| `→ <paste a message link>` | aim it *into* that thread |
| `→ #chan · 04-idea.md` | rename/renumber the thread's file |

You can even start a thread by writing one in the staging channel: a top-level message with a chrome line is adopted on the next `pull` (file created, target recorded); one without stays a note to self. That's only in a staging channel thrds created: a self-DM is shared by every session staged there, so a thread in it joins a session only when asked (`adopt -s`, `init -f`). Chrome is configured in `thrds.yml` (`staging_chrome`), appended after md→mrkdwn conversion and stripped before the reverse, and `promote` refuses to post a body still carrying one — publishing a secret-gist URL to a real channel is worth failing closed over.

**Finalizing.** Once a thread is `posted` or `dropped`, its staged copy re-renders with chrome in a `context` block — Slack strips the Edit affordance from messages carrying blocks, so the staged copy visibly locks. `reopen` moves it back to `draft` (keeping `posted_ts`, so a later `promote` syncs the existing message rather than double-posting). `finalize_terminal: false` disables.

**`fetch` gives `diff` a merge base.** Slack keeps no version of itself, so `fetch` keeps one for it: `refs/remotes/{staging,prod}` plus merge base `refs/heads/upstream`, each pointing at a commit whose tree is what Slack last projected. That turns `diff`'s two-way delta into a classification — *changed in Slack* (`pull` applies it), *changed locally* (`push` sends it), or *CONFLICT* (both moved) — distinctions a two-way diff structurally can't make. The refs are plain git: `git show upstream`, `git diff upstream HEAD`, `git diff staging prod` all mean what you'd hope. (`pull -n` is the raw dump of Slack's current state, no comparison.)

**Self-DM staging.** Staging can be your self-DM instead of a private channel thrds creates: `slck init -s dm` (it needs a user token with `im:history`, and `im:write` or `im:read` to find the DM). A thread you've already drafted by hand comes in with `slck init -f <link>` (a new session) or `slck adopt -s -c <channel> -t <ts> <slug>` (an existing one): its messages must all be yours, since Slack lets you edit only your own, and the thread's channel becomes the session's staging if it had none. From then on it's an ordinary staging thread: `push` edits changed messages in place and posts added replies, `pull` brings Slack-side edits back as commits, and the push gate applies. Because your own messages sit around the session's there, a push that would delete any (a reply cut from a file, a thread whose file is gone) lists them and asks first (`-y` doesn't). `archive` can't archive a DM, so it lists the session's messages, asks, and deletes them; a thread adopted from before the session stays unless `-a`. See [`specs/done/self-dm-staging.md`](specs/done/self-dm-staging.md).

**Prod push is per-thread, never whole-doc.** `promote` resolves the destination, prints it with the exact body, asks, then posts only that thread. `archive` is its own verb, refusing until every thread is `posted` or `dropped` (`-f` overrides).

A re-promote edits only the messages promote posted (it records their ts), in a thread of its own as in someone else's. A reply you typed by hand in Slack is left alone, even though it's yours, and new messages post after it. To edit that reply the thrds way, `slck adopt -r <ts or link> <slug>` takes it into the slug: it's recorded, and written into the thread's file at its place in the thread. Then edit it there, `push`, and `promote -n` plans one EDIT.

**Moving a posted thread.** Retargeting a thread that's already posted (`reopen`, then `retarget`, or `promote -c` / `-t`) aims it somewhere new while its posted messages stay put; `thrds.yml` keeps where they are (`posted_in`), and `status` notes the pending move. The next `promote` moves it, whatever the shape (top-level to replies in someone's thread, replies to top-level, one channel to another): its plan names both places, posts at the target, then deletes the old copy, last message first. It refuses when deleting an old root would orphan replies that aren't the thread's (`-o` deletes it anyway), or when this token didn't write an old message and so can't delete it (one you sent by hand needs your user token), and warns when others reacted to the old copy. Slack doesn't say whether anyone *read* it, so the plan can't. `-k` posts and keeps the old copy, recorded so `status` lists it and `slck rm` deletes it later; a delete that fails stays recorded too, and the next `promote` retries it. A move started from `slck watch` gets the same plan, checks and prompt. See [`specs/done/move-posted-thread.md`](specs/done/move-posted-thread.md).

**CRUD verbs** for ad-hoc operations — a first-class alternative to hand-rolled `chat.*` heredocs. These default to **raw mrkdwn** (send verbatim); `-m` opts into md→mrkdwn conversion (the opposite of the session verbs' default — see [`raw-mrkdwn-passthrough`][raw-spec]):

```bash
thrds slack history #foo -n 10           # last 10 messages (ts, sender, text)
thrds slack history #foo -n 0 -r -j      # all of history, thread replies included, as JSON (with metadata)
thrds slack thread  #foo 1783.1          # OP + replies as a table (`-j` = JSON)
thrds slack thread  #foo 1783.1 -m       # the thread as session Markdown, `+++` between messages
thrds slack rm      #foo 1783.1 1783.2   # delete msg(s); `-f` = orphans_ok
thrds slack post    #foo '*bold*'        # raw mrkdwn (`-m` = convert md first)
thrds slack post    #foo 'hi' -u 'Bot' -i https://cdn.example/a.png -t 1783.0
thrds slack edit    #foo 1783.1 'new'    # edit; raw by default
thrds slack permalink #foo 1783.1        # get workspace permalink URL
```

**Image blocks.** A trailing standalone `![alt](url)` line becomes a Block Kit `image` block after the message body. Its URL can be edited, so a job can converge the same OP with a new card URL and the image refreshes in place. If the bytes change under a stable URL, suffix `{bust}`: each post/edit appends a fresh `?thrds_bust=<minute>` param so Slack's URL-keyed cache refetches, while a no-op converge never touches it. See [`specs/done/editable-image-blocks.md`](specs/done/editable-image-blocks.md).

**Tables.** A Markdown pipe table goes out as a Block Kit `table` block, in place between the paragraphs around it. Alignment comes from the separator row (`:---`, `:---:`, `---:`), and cells keep their inline Markdown: bold, italic, strike, code, links, `<@U…>` mentions, emoji, and `<br>` for a line break. thrds bolds the header row itself, since Slack's phone apps don't. Every column wraps by default (`SlackClient(table_wrap=False)`, or `table_wrap=` on `post` / `edit`, for Slack's default of scrolling sideways). A comment on the line above a table sets its own wrapping: `<!-- table: wrap -->`, `<!-- table: nowrap -->` or `<!-- table: wrap=1,3 -->` (1-based columns). Read-back writes tables in one canonical form (outer pipes, one space around each cell, a style comment only where needed), and `sync` compares against that form, so a table padded for alignment doesn't re-edit every run. Slack's limits are per table: 100 rows, 20 columns and 10,000 characters of cell text. `table_block(rows, aligns=…, wrap=…)` builds one for callers that send their own blocks. See [`specs/done/slack-tables.md`](specs/done/slack-tables.md).

**Lists.** Slack's mrkdwn has no lists: it shows a `- item` line with a literal hyphen. So a message with a Markdown list sends its prose as `rich_text` blocks, which Slack shows as real bullets (`•`, `◦`, `▪` by depth) and numbers. Tables and images stay `table` and `image` blocks between them, and `text` keeps the mrkdwn for notifications. Nest with 4 spaces (2 or more columns past the parent's marker nests a level); an ordered list numbers from its first item. Read-back writes lists in one form (`- ` markers, 4 spaces a level, numbers in sequence), and `sync` compares against that form, so `*` markers, 2-space nesting or a blank line between items converge on the first push. `SlackClient(rich_lists=False)`, or `THRDS_RICH_LISTS=0`, sends lists as mrkdwn text again. A staging draft's chrome line goes in a `section` block after them, so, like a draft with a table, it shows no Edit button in Slack. See [`specs/done/slack-rich-text-lists.md`](specs/done/slack-rich-text-lists.md).

**Reactions.** A message's last line can list the reactions you want on it: `<!-- reactions: one two three -->` (Slack names, with or without colons, or the emoji themselves). `push` and `promote` converge your own reactions to that list after the content: they add what's missing in the listed order (so a poll's `1️⃣…9️⃣` show in order) and remove your others; `<!-- reactions: -->` removes them all. A message without the line keeps whatever reactions you tapped by hand, and `pull` writes the line for them. Others' reactions are never touched (Slack allows no one to). The line is an HTML comment, so gists don't show it, and it's never sent. `push -n` lists the changes (`react [0] +one -eyes`). Needs `reactions:write`. Others' reactions on a posted thread are a record instead: `pull` keeps them in `thrds.yml` (who reacted with what, per message), so an approval survives the message being deleted, and `status` shows them. See [`specs/done/reactions.md`](specs/done/reactions.md).

**Ready-state controls: `slck watch`.** From Slack, a staged thread can say it's ready, and be sent:

| in the staging thread | `slck watch` does |
| --- | --- |
| 🟢 on the OP | marks it `ready` and arms its promote: prints the plan, asks y/N in its terminal |
| 🔴 on the OP | marks it `draft`; a `push` is refused while it's there (🔴 wins over 🟢) |
| reply `@thrds push` | the same promote, plan and prompt |
| reply `@thrds retarget #chan` (or a link to a channel or a message) | `slck retarget` |
| reply `@thrds archive` | `slck archive`, asking first; the watch ends once staging is gone |

Nothing is posted without a `y` at the watcher's prompt, and `watch` has no `-y`: a tap in Slack never publishes by itself. A promote also needs the thread's file to hold what its staged copy does (else `pull` or `push` first), so what goes out is what was reviewed. It polls every 20 s (`-i`; `-o` polls once), backing off while Slack rate-limits it, and records each mark change and command it acted on in the thread's staging pointer in `thrds.yml`, so a restart doesn't repeat one. No hosted bot: it runs where the session lives. Commands mention the app's bot user, which `watch` finds from `THRDS_SLACK_BOT_TOKEN` and records in `thrds.yml`; from then on `pull` leaves command replies out of the thread's file and `push` leaves them in place, and a 🟢 / 🔴 you tap on a staged OP stays out of its `<!-- reactions: … -->` line. `slck retarget` also rewrites the staged OP's chrome line, so the next `pull` doesn't read the old target back. See [`specs/done/reactions.md`](specs/done/reactions.md) §3.

**Links Slack adds.** Slack makes some bare domains into links on its own, even inside a code span (`x.io`, `SlackClient.post`; `README.md` and `setup.py` stayed text in testing), and does the same to an email address or a bare URL. Read-back writes each one back as its plain text, and `sync` compares `[x.io](http://x.io)`, `[a@b.co](mailto:a@b.co)` and `<https://x.io/a>` as their plain text too, so a message containing one doesn't re-edit on every run. Slack still shows them as links.

**Headings, dividers and task lists.** Slack stores a Markdown heading (from a `markdown` block, or rich text pasted into its composer) as a `header` block with a `level`, and `---` as a `divider` block, splitting the rest into several `rich_text` blocks. Read-back takes every block in order: a `header` as a `#` heading of its level, a `divider` as `---`, a checklist as `- [ ]` / `- [x]`, and a code block with its language. Sending them is not done yet: a doc's `#` heading or `---` still goes out as literal mrkdwn text.

**The "(edited)" label.** Every `chat.update` records an edit (the message gains `edited.ts`), but Slack labels only edits by people: a message with a `bot_id` never shows "(edited)", so a bot token's edits to its own posts stay unlabeled ([`chat.update`][chat-update], [Modifying messages][modifying-messages]). The docs add that an update sending `blocks` hides it; in thrds' own checks a user token's edit showed it after a plain-text or `rich_text` body, but not under `section` blocks.

**Editable images: attached file vs. image block.** Both kinds edit in place (same `ts`, no new notification), but only an **attached file** offers Download / Save on Slack's phone apps:

| | Attached file | Image block |
|---|---|---|
| Phone Download / Save | Yes | No |
| Where it sits | Below all blocks | Where you put it |
| Swap | `edit(ts, …, files=[new])`, then delete the old file | A new URL (`{bust}`), or another uploaded file |

`SlackClient.replace_files(ts, [(name, data), …], content)` does the hourly-card swap in one call, for one file or several (`replace_file` for one):
1. It hashes each file. One whose bytes the message already has is reused, matched by the `thrds_files` hashes in its metadata. These are the same hashes the TS toolkit writes.
2. It uploads the rest, waiting until Slack has processed them.
3. It edits with exactly those files, in order.
4. It deletes the files the message no longer has, but only after the edit succeeded.

If an upload fails partway, this run's uploads are deleted. A failed edit deletes them when Slack definitely refused it, or keeps them when the write may have landed (`FileSwapError` carries their ids). On the phone, several attachments show as one horizontal row you swipe through, in list order, not a grid.

Slack never shows files on a message with a sender override (`username`, `icon_emoji` or `icon_url`, which make it a `bot_message`). `chat.update` with `file_ids` returns ok, but the message shows nothing. So `post(files=…)`, `edit(files=…)` and `replace_files` raise `CustomSenderFilesError`:
- before uploading or writing, when the call or client has an override, or the message reads back as `bot_message`;
- after the edit, when `chat.update`'s response reveals it: a `bot_message`, or `files` without the new ids. `replace_files` then deletes its uploads.

Attach files from a client without sender overrides. To keep a custom-named OP (a digest posted as "cw"), put the files on a plain reply in its thread: post it once from a client without overrides, then `replace_files(reply_ts, …)` each run. Reading a reply back by its ts returns the reply itself, so `previous` isn't needed (TS `specs/done/editable-images.md`, experiment 4 vii).

The pieces:
- `upload(name, data, channel=None, processed=None)`: an unshared upload polls `files.info` (`files:read`) every 0.5 s for up to 30 s until there's a `mimetype` and, for an image, thumbnails. A shared one (`channel`) doesn't wait unless `processed=True`: Slack's file message shows it once it's ready. The bytes POST retries a 5xx, a 429 or a timeout.
- `edit(..., files=)`: omitting it keeps the attached files, and `[]` detaches them.
- `post(..., files=)`, `delete_file`, `file_info`.

Processing took ~0.5 s for a 12 KB PNG and ~4.6 s for 3 MB. Attached before then, an image first renders as a generic file icon, and an image block on it fails with `invalid_blocks`. Measurements and Slack's behavior are in the TS branch's [`editable-images` spec][editable-images].

#### Tokens + scopes

The CLI reads the Slack token from `THRDS_SLACK_TOKEN` (deprecated alias `SLACK_THRDS_USER_TOKEN` still works, with a warning).

- **User token** (`xoxp-…`) — needed for the **session verbs** (`init`/`push`/`pull`/`diff`/`archive`/`list-sessions`/`recover`/`open`): staged posts are your Slack user's own, and only a token you own can `chat.update` them.
- **Bot token** (`xoxb-…`) — sufficient for the **CRUD verbs** and for programmatic `sync()`/`sync_linked()` when the bot owns the content lifecycle end-to-end.

Add scopes under **OAuth & Permissions** (User Token Scopes vs. Bot Token Scopes; names are identical):

| Scope | Needed for | Session verbs | CRUD / `sync()` |
| --- | --- | :---: | :---: |
| `chat:write` | Post / edit / delete messages | ✓ | ✓ |
| `channels:history`, `groups:history`, `mpim:history` | Read a thread back in a public / private channel or group DM (`im:history` below covers DMs): `pull`, `diff`, the reconcile in `push` / `promote`, `sync()` | ✓ (for the conversation types you use) | ✓ |
| `groups:write` | Create + archive staging PCs | ✓ (`init`, `push`, `archive`) | — |
| `im:history`; `im:write` or `im:read` | Self-DM staging: read your self-DM back; find it (`conversations.open`, else your DMs) | ✓ (`init -s dm`) | — |
| `groups:read` | Read + resolve `#name` for private channels | ✓ | ✓ |
| `mpim:read` | Look up a group DM (`conversations.info`) | If using group DMs | If using group DMs |
| `channels:read` | Resolve `#name` for public channels | ✓ (if pushing/pulling public) | ✓ (public channels) |
| `users:read` | Resolve foreign-author names on `pull` | ✓ (`pull`) | — |
| `emoji:read` | Download custom workspace emoji on `pull` | ✓ (`pull`) | — |
| `files:write` | Upload a doc's images (`![alt](path)`, `Msg(images=…)`), shown as image blocks | If a doc has images | If used |
| `files:read` | Wait until Slack has processed an upload (`files.info`): an image block on an unprocessed file fails with `invalid_blocks` | If a doc has images | If used |
| `chat:write.customize` | Per-message `username` / `icon_*` (bot token only — `post` errors under a user token) | If used | If used |
| `reactions:read` | `SenderChangePolicy` pre-flight (library) | — | If using aggressive-mode `sync` |
| `reactions:write` | Converge your own reactions to a message's `<!-- reactions: … -->` line | If used | If used |

Metadata visibility is app-scoped, so `recover` needs no additional scope.

#### `THRDS_SLACK_BOT_TOKEN` — get notified when a thread goes out

`promote` posts **as you**, and Slack marks your own messages read as it posts them — so a prod post is silent by default. Set `THRDS_SLACK_BOT_TOKEN` to a bot token and `promote` DMs you a link to the post it just made (from the app, which is what makes it a real notification). Setup: add bot scope `chat:write` + reinstall, and enable **App Home → Show Tabs → Messages tab** (no `im:write` needed — passing your `U…` id as the channel opens the DM implicitly). Unset → `promote` says so and carries on; DM failure warns but never fails the post it's reporting on. The same token is how `slck watch` finds the bot user its `@thrds` commands mention (`auth.test`, no scope needed).

#### `slck demo` — a live end-to-end check

`slck demo '#scratch'` runs push and promote for real, in a scratch channel you're in. It posts a bystander thread: an OP and a reply from the app bot (`THRDS_SLACK_BOT_TOKEN`), plus a reply of yours posted outside any session. Then it promotes a throwaway session's thread into it and re-promotes an edit. It checks that the promote only appended, that the re-promote edited only the changed message, that every bystander is as posted, and that `pull` finds nothing new. If the bot also has `reactions:write`, it reacts to the session's posted messages, and the demo checks that `pull` records those reactions (`status`'s last column). Afterwards it deletes what it posted and clears its staging (your self-DM by default; `-s pc` makes and archives a private channel). It prints a scorecard and exits 1 if a check failed. `-k` keeps everything, as does a failed check. See [`specs/done/live-e2e-demo.md`](specs/done/live-e2e-demo.md).

#### App manifests — `slck app`

A repo that posts to Slack can commit its app's `slack-manifest.yml` and treat it as the source of truth:

```bash
slck app login            # once per workspace: paste a configuration refresh token (hidden prompt, or -s for stdin)
slck app link A0123456789 # tie slack-manifest.yml to an app made in the web UI (writes its header line)
slck app export -o slack-manifest.yml A0123456789  # or bootstrap the file from the live app
slck app diff             # live → local, ignoring scope order and the defaults the export fills in; exit 1 on drift
slck app apply [-n] [-y]  # validate, show the diff, confirm, update the app
slck app create           # new app from the file; prints the install URL and the steps with no API
slck app delete A0123456789  # delete an app for good (names it and asks first; -y skips the prompt)
slck app creds [-s -c ID]    # store an app's client ID and secret, for an app `create` didn't make
slck app install -o bot=envrc:SLACK_BOT_TOKEN -o webhook=clipboard  # OAuth install; values go to sinks, never the terminal
```

The manifest API takes an app configuration token. It belongs to you and a workspace, not to one app, and lasts 12 hours. Generate one under "Your App Configuration Tokens" at <https://api.slack.com/apps> and give `login` the refresh token. thrds keeps the pair in `~/.config/thrds/slack-app-tokens.json` (mode 600) and rotates it when it's about to expire. The file's first line, `# thrds-slack-app: APP_ID TEAM_ID`, is a YAML comment, so the file still pastes into the web UI. Icons stay manual; `create` prints where to upload one. See [`specs/done/slack-app-manifests.md`](specs/done/slack-app-manifests.md).

`slck app install` runs the app's OAuth flow itself. It opens Slack's authorize page and catches the redirect on `http://localhost:29382/callback`, which the app's manifest must list under `oauth_config.redirect_urls`. It then sends each value the install makes (an incoming webhook URL, a bot token, a user token) where `-o KIND=SINK` says: `clipboard`, `envrc:VAR[@FILE]` (rewrites `export VAR=…`, mode 600), `gh:NAME[@OWNER/REPO]` or `wrangler:NAME`, always on stdin. The summary names each value by prefix and length only. It needs the app's client ID and secret: `create` keeps them (in `~/.config/thrds/slack-app-credentials.json`, mode 600), and `slck app creds` enters them for an app made in the web UI. Each install with `incoming-webhook` adds another webhook; earlier ones keep working. See [`specs/slack-app-install.md`](specs/slack-app-install.md).

### GitHub — `thrds github` / `ghpr`

"Clone" a GitHub PR or issue — title, description, comments, review threads — to local markdown files, edit them in your editor (full markdown, no textarea, no character limits), and push back, mirrored to a secret gist for history and sharing.

This was [`ghpr`][ghpr] (PyPI: [`ghpr-py`][ghpr-py]), a standalone tool that converged on the same sync model from the other direction; it now lives here as a platform adapter ([`thrds/platforms/github/`](thrds/platforms/github/) — its [README](thrds/platforms/github/README.md) has the full docs). Installing `thrds` installs **`ghpr`**, which *is* the `thrds github` group — same arrangement as `slck`, so every existing `ghpr` invocation (and the `ghprc`/`ghprd`/`ghprp` aliases) keeps working.

```bash
ghpr clone owner/repo#123        # or a PR/issue URL, or bare inside a repo on a PR branch
ghpr diff                        # local vs GitHub, with ownership warnings for others' comments
ghpr fetch                       # snapshot GitHub into `refs/remotes/github`; touches nothing else
ghpr pull [-m rebase|merge|overwrite]
ghpr push                        # send committed local state to GitHub + gist; refuses a non-FF
ghpr sync                        # pull, then push
ghpr show / ghpr open            # print / browse the PR + gist URLs
ghpr review …                    # local ops on review threads (synced on next push)
ghpr init / ghpr create          # draft a NEW PR/issue in gh/drafts/<slug>/, then file it
ghpr ingest-attachments          # rewrite user-attachment URLs to durable gist permalinks
```

**Clone layout.** Clones live in `gh/<number>/` (the platform's conventional short form — the dir isn't named for the tool): `repo#123.md` holds title + description, each comment is its own `zNNNNNN-<author>.md`, review threads get their own files. Each clone is a git repo with `refs/remotes/github` as GitHub's tracking ref — reflog and all — so `git diff HEAD github` is "what changed on GitHub", and fetch/pull/push mean exactly what they mean in git.

**Drafts.** A `new*.md` file posts as a new comment on the next `push`; review-thread reply drafts post only once *committed*, so you can stage several and publish selectively. `ghpr init <slug>` scaffolds a whole new PR/issue under `gh/drafts/<slug>/` and `ghpr create` files it (the dir then becomes `gh/<number>/`).

### Discord — `thrds discord`

Two delivery models. **Paste** (`render`/`preview`) posts *as you* — Discord bans user-token automation, so there's no "post as me" — while **bot push** (`push`/`thread`) posts *as a bot*. `render` prints the doc to stdout and auto-runs `lint` (flags tables and raw `@name` — constructs Discord's user-message renderer drops; masked `[text](url)` links do render):

```bash
thrds discord init draft.md      # scaffold session dir + gist (no channel/bot)
thrds discord lint               # just the MD-compat warnings
thrds discord render | pbcopy    # MD → clipboard (warnings → stderr)
thrds discord open               # browse the gist
thrds discord preview            # Discord-faithful live preview + edit loop
thrds discord push -N "Title"    # post as a bot: OP → channel, replies → thread
thrds discord thread             # dump the pushed thread's messages (id + content)
```

`preview` serves the doc at `localhost:3077`, rendered through Discord's real markdown semantics (a vendored, prebuilt bundle of the `discord-agent` parser/renderer — no node needed at install time; `scripts/sync-preview-bundle` refreshes it, `thrds/preview/BUNDLE_PROVENANCE` records the source commit). Edits in the page save back to the `.md` (mtime-guarded, conflict banner on races); `-c` commits each save, so UI iterations land in the gist trajectory like any other edit.

`push` posts the doc as a bot: the OP (before the first `+++`) goes to the channel and each reply into a thread opened off it (`thread` dumps that thread back). Re-pushing a session reconciles the live thread to the doc (edit changed messages, add new replies, delete removed ones); the one unsupported transition is growing a lone OP into a thread on re-push (re-init for that). Config comes from `THRDS_DISCORD_BOT_TOKEN` (never a flag) plus `--channel`/`THRDS_DISCORD_CHANNEL` and `--guild`/`THRDS_DISCORD_GUILD`; `-n` previews the plan with no token. A bot posts under one identity — for **per-message sender** (avatars/names, like the Slack digest's mosaic), give a reply a custom sender in the doc and `push` routes it through a webhook:

```markdown
---
sender.alice.name: Alice
sender.alice.avatar: https://example.com/alice.png
---
Weekly digest.

+++ as alice
Alice shipped X.
```

The bot posts the OP + opens the thread; each `+++ as <name>` reply posts through the webhook (`DiscordWebhookClient`) with that profile's name/avatar (`sender.<name>.avatar` takes a URL or a `:emoji:`). This needs `THRDS_DISCORD_WEBHOOK` (a secret — never a flag); the OP itself can't carry a custom sender (it anchors the thread as the bot). Programmatic callers build `Thread([Msg(...)])` and hand it to `DiscordHybridClient` directly. See [Platform capabilities](#platform-capabilities), [`specs/doc-sender-syntax.md`](specs/doc-sender-syntax.md), and [`specs/done/discord-push.md`](specs/done/discord-push.md).

### Bluesky — `thrds bsky`

Same shape, different lints: bsky's chief drafting pain is the **300-char post limit** (per paragraph), so `lint` flags paragraphs whose posted text is over it. Bluesky has no markup, so links go out as facets: a bare URL gets a link facet, `[text](url)` posts as `text` linked to `url` (and counts as `text` toward the limit), `@handle.domain` becomes a mention and `#tag` a hashtag. Read-back writes a labeled link back as `[text](url)`:

```bash
thrds bsky init draft.md         # scaffold session dir + gist
thrds bsky lint                  # post-length warnings
thrds bsky render | pbcopy       # MD → clipboard
thrds bsky open                  # browse the gist
```

### Mastodon — `thrds mastodon`

Same phase-1 shape as `discord`/`bsky` — init + render + lint + open, gist-mirrored, no live `push` verb yet. Mastodon doesn't parse Markdown either, but the server links bare URLs itself, so there are no facets to send and a masked link renders literally (`lint` warns). The default post limit is a longer **500 chars** (instance-configurable):

```bash
thrds mastodon init draft.md     # scaffold session dir + gist
thrds mastodon lint              # 500-char + masked-link warnings
thrds mastodon render | pbcopy   # MD → clipboard
thrds mastodon open              # browse the gist
```

Unlike Bluesky, Mastodon has a **first-class edit API** (`PUT /api/v1/statuses/:id`, keeping the post id + engagement), which is why it's the better public-syndication target for a bot whose posts get corrected after the fact. `thrds.mastodon.MastodonClient` is a full `ThreadClient` (stdlib-only, real `edit()`) importable for scripting posts directly, and `thrds mastodon push` posts / reconciles a doc live (tested against an emulator; a live-instance smoke test is still pending; `specs/done/mastodon-platform.md`).

### Capture — `thrds capture`

Capture-only sessions: same on-disk shape (git repo + gist mirror), no platform target — for capturing the iteration history of a post you'll paste somewhere `thrds` doesn't (yet) integrate with. The minimal flow is two commands → a secret, one-file, two-revision gist:

```bash
dir=$(echo "$claude_draft" | thrds capture init)   # secret gist, revision 1; session dir → stdout
echo "$final_msg" | thrds capture update "$dir"    # revision 2 (unchanged content = no-op)
```

`init` takes stdin (slug derived from the first line, or `-s`) or a `DOC_PATH`; `update` replaces the doc from stdin and pushes one revision (`SESSION_DIR` defaults to the CWD). For hand-editing sessions:

```bash
thrds capture init draft.md      # scaffold session dir + gist mirror (no channel)
thrds capture push               # commit doc changes and push to the gist
thrds capture open               # browse the gist
```

Capture gists hold **only the doc**: `thrds.yml` is a local, git-excluded file (and, like every fresh `thrds.yml`, holds only non-default fields — ~4 lines).

### History — `slck versions`

Every session is a git repo, so its history is the record of how a post evolved: hand edits, an agent's revisions, `pull`s of edits made in Slack. `versions` reads that history as messages rather than lines. It works in every session kind (`slck versions`, `thrds capture versions`, `thrds discord versions`, …), with or without a gist:

```bash
slck versions                 # serve the viewer on 127.0.0.1:3079 (-p PORT, -O/--no-open, -H HOST, -e)
slck versions log -n 5        # the timeline: sha, date, kind, a summary per revision
slck versions diff            # the last commit, as a semantic diff (HEAD^..HEAD)
slck versions diff A..B -f    # any two revisions; -f shows unchanged parts, -w whitespace, -j JSON
```

```
e41d0c2  2026-12-19 14:05  edit     alpha → alpha2  (HEAD)
9b07a53  2026-12-19 14:04  promote  alpha: state draft → posted, target – → #general
51c8e6f  2026-12-19 14:03  reorder  beta: moved 02 → 01 · alpha: moved 01 → 02
6f2d9b1  2026-12-19 14:02  edit     alpha: 2 messages edited · beta: +1 message
```

Threads are aligned by slug, so a renumber or a `migrate` is an event and not a delete-and-re-add. Messages are aligned by the `msg_ts` `thrds.yml` records for each remote (each push records what it wrote, each pull and `adopt -s` what it read), otherwise by similarity: an edit, a rewrite (removed + added) and a move each read as what they are. Within a message, prose diffs by word (a link's URL counts even when its text is unchanged), tables by cell, code by line. The viewer renders the session as Slack shows it, with the changes inline or side by side, and one message's versions in a side panel. A slightly edited line shows as one line with its changes marked; a heavily rewritten one as its old line above its new one (the `merge` and `pair` thresholds, beside the modes). Its URL holds the view (`?a&b&mode&t&m&merge&pair&all`), and without `b` it follows the newest version, so it can stay open while an agent iterates. Its list says what each version is: what happened ("to Slack · staging", "from Slack", "local edit", each badge explained on hover) and what changed ("Sent to staging: [0] edited, [3] added", with the first change's words); a push's changes are what it sent, since the last push or pull. Versions that changed no message (state, layout) hide until shown. Edits not yet committed show as the newest version, `local edits` ("Whitespace only" when that's all they are), and a user mentioned by id (`<@U…>`) shows by name once `push` or `pull` has looked them up (`thrds.yml`'s `user_names`).

The newest version's messages can be edited in the page, in the `rendered` mode's `compact` and `slack` views: click a message (or `e` on the current change) for its Markdown, with a preview as that view draws it (in `slack`, as Slack would), and save with ⌘↵ (esc cancels). Each message's bar, on hover, can also split it at the cursor, join it with the next, add a reply after it, move it up or down, and delete it (asking once more). A save writes the thread file and commits nothing: it shows as `local edits`, for `push` (or the `plan…` menu) to send. Their entry in the list has a `discard` (asking once more), which puts each edited thread file back as committed. Replies by others (`+++ @author`) stay as they are, and the OP stays from your default sender. A save refuses, keeping your text, if the message changed since the page drew it (an editor, an agent, a `pull`).

In a Slack session, with a token in the environment, the `plan…` menu shows what `push` or `promote` would do now: a dry run against Slack, each message as Slack has it beside what would be sent. When the session is staged in your self-DM, a push plan has a "push" button: it asks once, then sends exactly that plan (`slck push` runs), or refuses if the plan has changed since. The page may edit and push only when the viewer serves localhost, or with `-e` on another address (`-H`).

`thrds ui [DIR]` serves every session under a directory (default: here) in one viewer, on 127.0.0.1:3080 (same options). Its first page lists them, most recently active first: each one's platform logo (linking to its thread, the channel its threads share, its post or its gist), whether it has local edits, when it was last edited and pushed, and its threads with their states (draft, ready, posted, dropped) and where each one is (`self-DM`, `#channel`), linked to its message there; or its one doc. Each opens in the viewer above, with a link back to the list. A session is a git repo with a `thrds.yml`; the walk skips dot-dirs and `node_modules`, runs in the background (the list fills in as it goes), and `rescan` walks again. Each session's plans and pushes run with its own `.envrc` (through `direnv`), so they reach its workspace with its token, as `slck` run in its directory would; the list asks Slack the same way for what a session's state lacks (its workspace's address, for links to staging messages, and channels' names), once per token.

The diff runs in TypeScript: the viewer's page computes it from the raw history the local server sends, and `log` / `diff` run the same engine (vendored with the viewer) through `node`, which must be on `PATH`.

A session with a gist can also be read on the web: `slck open -v` opens the gist in the hosted viewer, at `https://thrds.oa.dev/g/<gist_id>` (set `THRDS_VIEWER_URL` to use another deployment). The hosted viewer (`site/` on the [`ts` branch][ts-branch]) clones the gist in the page and runs the same engine. Each deployment shows only its owners' gists. A secret gist is readable by anyone with its id, so the viewer exposes nothing the gist link doesn't.

For example, [a made-up session][demo] ([its gist][demo-gist]): a weekly digest drafted, staged in a Slack self-DM, revised, and pulled back. The image at the top of this page is its revision that tightened the numbers. Below are the same revision as Slack would draw it (`view=slack`), and the pull, which brought back an edit made in Slack and a reply:

![The same revision in the slack view: the thread as Slack draws it, the removed reply struck through and the added ones marked in the gutter][versions-slack]

![The pull: message 3 edited in Slack, and a reply added][versions-pull]

The images in `screenshots/` are taken from that page: run [scrns] in the repo root (it reads `scrns.config.json`) to retake them.

### `THRDS_NO_PUSH`

Every state-mutating verb auto-commits **and pushes** to the session's gist. `THRDS_NO_PUSH=1` keeps the local commits and skips every push (announced on stderr, never silent) — useful when exercising a real session's code paths without writing to its gist, including from a *copy* of a session dir, which carries `.git` and its remotes along and so is not by itself an isolated sandbox.

## Platform capabilities

What each transport can do. The columns are the five sync clients — Slack (`SlackClient`), Discord under a bot token (`DiscordClient`) vs. via a channel webhook (`DiscordWebhookClient`), Bluesky (`BskyClient`), and Mastodon (`MastodonClient`). GitHub is a different model (see below the table).

| | Slack | Discord (bot) | Discord (webhook) | Bluesky | Mastodon |
|---|:---:|:---:|:---:|:---:|:---:|
| Post a message | ✅ | ✅ | ✅ | ✅ | ✅ |
| Edit a message | ✅ | ✅ | ✅ | ❌ → delete+repost | ✅⁶ |
| Delete a message | ✅ | ✅ | ✅ (own) | ✅ | ✅ |
| Read / list a thread (needed to reconcile) | ✅ | ✅ | ❌ (pair with a bot) | ✅ | ✅ |
| Post with a custom sender (name + avatar) | ✅ | ❌ | ✅ | ❌ | ❌ |
| Turn a message into a thread | auto¹ | ✅ (explicit) | ❌ (can't open one) | auto¹ | auto¹ |
| Reply into a thread | ✅ | ✅ | ✅ (`?thread_id=`) | ✅ | ✅ |
| Edit a reply | ✅ | ✅ | ✅ | ❌ → delete+repost | ✅⁶ |
| Post a reply with a custom sender | ✅ | ❌ | ✅ | ❌ | ❌ |
| **Edit an existing message's sender** | ❌ | ❌ | ❌ | ❌ | ❌ |
| Attach an image / file | ✅² | ❌ | ✅² (upload) | ❌ | ❌ (deferred) |
| Refresh that image in place (on edit) | ✅² | ❌ | ✅² | ❌ | ❌ |
| Custom emoji inline in text | ✅³ | ✅³ | ✅³ | ❌ | ✅³ |
| Labeled link (`[text](url)`, text ≠ URL) | ✅⁴ | ✅⁴ | ✅⁴ | ✅⁴ | ❌⁴ |
| — with an emoji in the label | ⚠️⁵ | ❌⁵ | ✅⁵ | ⚠️⁵ | ❌ |
| Strikethrough (`~~text~~`; Slack gets `~text~`) | ✅ | ✅ | ✅ | ❌ (tildes show) | ❌ (tildes show) |
| Table (from a Markdown pipe table) | ✅ | ❌ | ❌ | ❌ | ❌ |
| Per-message char limit | 4000⁷ | 2000 | 2000 | 300 / paragraph |

¹ Slack and Bluesky thread *implicitly*: a reply addresses the OP's own id (Slack's `thread_ts`, Bluesky's reply refs), so any message is already a thread root — there is no separate "create thread" call. Discord's thread is a distinct channel that must be `create_thread`'d off the OP (a message id isn't a channel), which is why `sync` has the `open_thread` seam that only `DiscordClient` implements.

² Two different mechanisms, **one authoring surface** — a `Msg(content, images=[Image(url=…, path=…, alt=…, bust=…)])`, or a trailing `![alt](target)` line in a doc, either way an `Image` (`specs/unified-image-attachments.md`). A picture in the message that updates in place, keeping the same message id (no repost). **Slack** references a hosted URL in a Block Kit *image block* and refreshes it by editing the block's URL; a `{bust}` forces a refetch when the bytes change under a stable URL (`specs/done/editable-image-blocks.md`). The **Discord webhook** uploads the bytes as a real multipart *attachment* and refreshes by re-uploading on edit; a `url` image it fetches first. A hosted **URL is the cross-platform currency** — it works on both. Local `path` bytes upload on Discord (webhook multipart) and on **Slack** too: Slack hosts them via its external-upload flow and references the file in the block by id (`slack_file`), content-addressed so a re-push uploads iff the bytes change (`specs/done/slack-lazy-image-upload.md`). The Discord **bot** API can attach files too, but only the webhook transport is wired (what the per-sender digests use). Bluesky's image embeds aren't wired.

³ Custom emoji live *inline in the message text*, a different slot from the sender avatar (which is a hosted image URL, not an emoji). The syntax differs: **Slack** references workspace emoji by name — `:my_emoji:`; **Discord** references them by `<:name:id>` (static) / `<a:name:id>` (animated), resolving to a **guild** emoji (uploaded to a server) or an **application** emoji (owned by the bot app — the reusable, Slack-workspace-like option). Who can *render* them differs by transport: the **bot** always can; a **webhook** only if it's **app-owned** (created by the bot via `POST /channels/{id}/webhooks`, so its `application_id` is the app's). A **user-created** webhook (the "Integrations → Webhooks" kind) **silently strips** `<:name:id>` to the bare text `:name:` on ingest — so app-emoji digests need an app-owned webhook, which `discord push` **auto-creates** from the bot token when no webhook is configured. `discord push` also rewrites `:name:` → `<:name:id>` for the app's own emoji (where it round-trips), so you author the readable `:name:` and it renders as the custom emoji (`specs/done/discord-app-emoji.md`). Bluesky has no custom emoji. **Mastodon** renders `:shortcode:` for *instance*-hosted custom emoji (admin-managed, uploaded per-instance; there's no per-user upload and no Discord-style `<:name:id>`-by-id form), so a shortcode the instance defines renders inline; thrds doesn't rewrite or substitute them.

⁴ Labeled links — display text ≠ URL. **Slack** uses `<url|text>` mrkdwn; **Discord** renders `[text](url)` in ordinary message content, bot and webhook alike, since its 2023 markdown update (with a click-through interstitial for untrusted domains — `specs/done/discord-masked-links-render.md`). **Bluesky** has no markup at all: a link is a *facet* over a byte range of the post's text, and a post without facets shows its URLs as plain, unclickable text. thrds sends a bare URL with a link facet over itself, and `[text](url)` as `text` with a link facet carrying `url` (`thrds/bsky_text.py`). **Mastodon** is the same story: vanilla Mastodon doesn't parse markdown, so `[text](url)` renders literally (the `mastodon/masked-link` lint warns) and bare URLs auto-link.

⁵ An emoji *inside* the link's label — narrower than emoji inline in text (footnote ³), and a thrds-only styling reach (no Discord/Slack client lets you hand-compose one). **Slack** (⚠️): a raw Unicode character renders (it's just text in the label), but a `:shortcode:` — standard *or* custom — stays **literal** (emoji substitution doesn't run inside a link label), so a custom emoji, which has no Unicode form, can't appear in a Slack link at all. **Discord bot** (❌): any emoji in the label, Unicode or `<:name:id>`, **breaks the whole link** — it falls back to literal `[…](…)` (a *bare* emoji renders fine, just not inside a link). **Discord app-owned webhook** (✅): both Unicode and custom `<:name:id>` render in the label (a *user-created* webhook first strips `<:name:id>` to `:name:` per footnote ³, so custom shows literal there). Verified live 2026-09-15. **Bluesky** (⚠️): the label is plain text under a link facet, so a Unicode emoji renders; Bluesky has no shortcodes or custom emoji.

⁶ **Mastodon edits in place** — `PUT /api/v1/statuses/:id` (available since Mastodon v3.5) keeps the status id and its boosts / favourites / replies, so `MastodonClient.edit` never falls back to delete+repost. This is the property Bluesky lacks and the reason thrds grew a Mastodon target (`specs/done/mastodon-platform.md`); the client and `thrds mastodon push` are implemented and tested against an emulator.

⁷ On a message's `text`. A longer body (Slack `post` / `edit`) goes out as `section` blocks of at most 3,000 chars each, split at blank lines, with `text` cut to fit as the notification fallback (`fallback_text`). Outside a staging sync a paragraph over 3,000 splits at its line breaks; in a sync it raises, since that split would pull back as a paragraph break. What's left is Slack's per-section and 50-block limits: a single line over 3,000 raises.

Reading the table:

- **Editing a sender is impossible everywhere.** The sender (display name + avatar) is fixed when a message is posted. Slack's `chat.update` and Discord's webhook edit both silently ignore `username`/`avatar` on edit; the Discord bot API and Bluesky have no per-message sender at all. So a per-sender mosaic can be *built* incrementally but never *re-attributed*.
- **Custom senders:** Slack does it under one bot token (`chat:write.customize`). Discord's bot token is a *single* identity — per-message name/avatar needs the **webhook** transport. For a threaded per-contributor digest, pair the two: a `DiscordClient` opens the thread and owns reconcile, and a `DiscordWebhookClient` fans the per-sender replies into it via `?thread_id=` (`DiscordClient.post` *raises* on a sender override rather than silently dropping it, pointing you here). The **OP** can carry a sender too — `DiscordHybridClient` webhook-posts it to the parent channel and the bot opens the thread off it (a bot can `create_thread` off any channel message, webhook-authored included); its edits route back to the webhook with no `?thread_id`. Bluesky posts only as the logged-in account.
- **Reconcile (declarative edit-in-place) needs read + edit.** Slack, Discord, and Mastodon converge a live thread to the doc (edit changed messages, add/delete the rest). Bluesky has no edit API, so any content change degrades to delete+repost — losing reactions, permalinks, and position — and it can't reconcile a mixed-author thread. Mastodon *does* have an edit API (footnote ⁶), which is why it's the better public-syndication target for a bot whose posts get corrected after the fact.

**GitHub** (`thrds github` / `ghpr`) is deliberately not in the table: it edits issue/PR **bodies and comments** as the authenticated user — no bots, no per-message senders, no thread creation. Its "thread" is the issue or PR and its comment list, and its verbs are clone → edit locally → push, not a live declarative sync.

## Library

```python
from thrds import SlackClient, Thread

slack = SlackClient(token="xoxb-...", channel="C0AQC2VKEJF")
thread = Thread(messages=["OP text", "Reply 1", "Reply 2"])

result = slack.sync(thread)                                  # create new thread
result = slack.sync(thread, thread_ts="1775516040.743629")   # converge existing one
```

```python
from thrds import DiscordClient, BskyClient

discord = DiscordClient(token="bot-token", channel_id="1489279547689140505")
result = discord.sync(thread, thread_id="1490821926288097503")

bsky = BskyClient(handle="you.bsky.social", password="app-password")
result = bsky.sync(thread)   # no edit API: falls back to delete+repost on change
```

Per-message senders on Discord need the webhook transport — a bot token is a single identity, so the webhook fans per-sender replies into a bot-opened thread (`DiscordClient.post` *raises* on a sender override rather than silently dropping it). `DiscordHybridClient` wraps the pair so one declarative `sync` does the whole threaded per-contributor digest. Each message is routed by whether it needs the webhook: a `Msg` carrying a sender **or an attachment** posts (and re-push-edits) through the webhook, bare replies stay on the bot. This applies to the OP too — a plain OP is the bot's identity, but an OP with a sender or a file is webhook-posted to the parent channel and the bot opens the thread off it:

```python
from thrds import DiscordClient, DiscordHybridClient, DiscordWebhookClient, Image, Msg, Thread

bot = DiscordClient(token="bot-token", channel_id="1489279547689140505", guild_id="…")
hook = DiscordWebhookClient("https://discord.com/api/webhooks/…")
digest = DiscordHybridClient(bot, hook)

result = digest.sync(Thread(messages=[
    # OP with a custom sender + an attached plot → webhook; bot threads off it.
    Msg("GCS usage — August", username="GCS usage", icon_url="https://…/cal.png",
        images=[Image(path="plot.png")]),
    Msg("8/1 — 3,253 TB", username="8/1 — 3,253 TB", icon_url="https://…/up.png"),
    Msg("8/2 — 3,252 TB", username="8/2 — 3,252 TB", icon_url="https://…/down.png"),
]), thread_name="GCS usage — August")

# Re-push reconciles: edits go back to the transport that authored each message
# (the webhook OP edits via the webhook, with no ?thread_id). A `Msg.images` change
# re-uploads the attachment whenever that message's text also changed.
digest.sync(updated_thread, thread_id=result.thread_id)
```

Because sender is fixed at post time everywhere (see the matrix above), a reply that was bot-authored on an earlier push keeps that identity on re-push — only its content edits. The primitives are still usable directly if you want to drive the two transports yourself.

### Sync algorithm

Given desired messages `M` and existing thread messages `N`:

1. **Delete** extras from the end (backwards — replies before OP)
2. **Edit** overlapping messages where content changed (skip unchanged)
3. **Post** new messages at the end

Foreign (non-editable) messages — e.g. human replies in a bot thread — are skipped: sync only touches the bot's own messages.

### Linked summary threads

Post summary bullets that link to detail messages in the same thread:

```python
from thrds import LinkedThread, Section

linked = LinkedThread(
    summary_prefix="# Daily Digest",
    sections=[
        Section(title="Topic A", summary="Brief summary", body="Full detail text..."),
        Section(title="Topic B", summary="Another summary", body="More details..."),
    ],
)
result = discord.sync_linked(linked, thread_id="...", guild_id="...")  # [**Title**](url)
result = slack.sync_linked(linked, thread_ts="...")                    # <url|*Title*>
```

Two-phase: posts all messages with placeholder links, then edits summaries with real links once message IDs are known.

### Dry run / diff preview

```python
result = slack.sync(thread, thread_ts="...", dry_run=True)
print(result.format_preview(color=True, prefix="thread: "))
```

```
thread: SKIP [0] (unchanged)
thread: EDIT [1]
thread:   -old message text
thread:   +new message text
thread: POST [2]
thread:   +entirely new message
```

Each `Action` carries `prior_content` (for EDIT/DELETE) alongside `content`, enabling colored unified-diff output via `action.format()`.

### Bulk rewrite (Slack)

Brings an app's existing messages up to date after it changes how its posts look (an emoji vocabulary, a label, a layout). You review the changes first. It works on messages thrds didn't post itself, chosen by the app (`thrds.rewrite`, `specs/done/bulk-rewrite.md`):

```python
from thrds.rewrite import Desired, Skip, apply, find_history, plan, substitute

found = find_history(slack, "C0123", oldest="1790000000", include_replies=True)
p = plan(found, substitute({":large_green_circle:": ":white_check_mark:"}))
print(p.format_preview())       # or p.save("plan.json") for later review
report = apply(p, slack)        # dry run: checks each message, writes nothing
report = apply(p, slack, dry_run=False, receipts="plan.receipts.jsonl")
```

1. **Find:** `find_history` (optionally with replies), `find_thread` or `find_ids`. Each `Found` has the wire text, blocks, sender, files and its place in the thread. Only this token's own posts are included, matched by bot or user id, never by `username`.
2. **Render:** the app's `render(found) -> Desired(text, blocks=None, sender=None) | Skip(reason) | Delete(reason=None)`, which re-derives the message from its own data. `substitute(mapping)` is a built-in render. It rewrites text and blocks, and renames `emoji` elements. It drops blocks that are only `rich_text`, so Slack re-derives them from the new text, unless they hold a list (Slack can't re-derive one).
3. **Plan:** pure, and serializable as JSON. Each message gets one action:
   - `edit`;
   - `repost`, when the sender changes, which `chat.update` can't do;
   - `delete`, when the render returns `Delete` (`blocked` for a message with replies);
   - `noop`;
   - `skip`;
   - `blocked`, for another author's message, a sender change on a message with replies or one that isn't last in its channel or thread (`reorder_ok` allows the move), or files under a new sender override.

   `plan(found, render, posts=[Post(channel, thread_ts, Desired(…), key=None)])` adds a `post` per new message, for changes that aren't 1:1 (a thread's replies switched to another style). A post's `ts` in the plan is its key (the app's, or `post-<content hash>`) until it has one. `delete_after_posts=True` makes each delete wait for every post in the plan, across runs; `atomic=True` tells a review page to apply the plan whole.

   New text over 4,000 chars is planned as `post` / `edit` send it (`sendable`): beside blocks it becomes the capped fallback, and text-only it goes out as `section` blocks split at line breaks, with that fallback. It's `blocked` only when Slack can't take it: a line over 3,000 chars, more than 50 sections, or a `table` block past Slack's per-table limits.
4. **Apply:** re-reads each message first. If its content no longer matches the planned hash, the action is `stale` and nothing is written. If it already shows the new content, it's `already`. Writes are paced, 1.2 s apart by default. A repost posts the new message before deleting the old one, keeping the old message's metadata and files. Likewise every `post` runs before any `delete` (`apply_order`), and a post that fails holds the run's deletes (`pending`, with the reason), so a failure leaves a duplicate, never a loss. With `receipts`, a re-run skips what's done; a real run with posts needs them, so a re-run never posts twice. `report.posted` maps each post's key to its ts.

**Same content** (`noop` when planning, `already` when applying) is compared as Slack stores a message. `&amp;` `&lt;` `&gt;` equal `&` `<` `>`, in the text and in every block string. With blocks, the blocks are what renders, and the text is only the notification fallback, so its runs of whitespace don't count but its words do. Without blocks the text must match. Also ignored: block ids, the size fields Slack adds to an image block, and a mrkdwn text's default `verbatim: false` or a plain_text's default `emoji: true`.

CLI: `slck rewrite plan -c CHANNEL [-t TS | -i TS… | -a/-b bounds -w] (-s OLD=NEW… | -r MODULE:FN) -o plan.json`, then `slck rewrite show plan.json [-k edit] [-j]` (`-j` adds per-action diffs, for a review UI), then `slck rewrite apply plan.json [-y]`. Without `-y`, `apply` is a dry run. `slck rewrite review plan.json` serves a review page on localhost. It draws the plan as the threads it changes, as Slack would show them, each change marked in place (or as it is now, or as planned), with filters, selection, and Check and Apply buttons; a `compact` view lists the changes alone, and `lines` diffs the raw text. The page is the TS package's `PlanView` (`@open-athena/thrds/plan-view`), which apps can embed behind their own auth.

### Features

- **Foreign message preservation**: non-bot messages in threads are skipped during sync (no `cant_update_message` errors)
- **Retries** (`thrds/_http.py`, shared by Slack and Discord): a 429 waits its `Retry-After`; a 5xx, a timeout or a dropped connection is retried with exponential backoff, but only for calls that can't land twice: a Discord bot's message create carries an enforced `nonce`, so it's retried, while a Slack `chat.postMessage`, a Discord webhook post or another create raises instead (`SlackApiError` / `DiscordApiError`, whose `definite` is False: it may have landed); a non-JSON 2xx (a Cloudflare page) is retried. Configurable `pace` + `jitter`; Discord 30046 (edit limit on old messages) falls back to delete+repost
- **Orphan guard**: Slack `delete()` raises `OrphanedRepliesError` rather than orphaning thread replies
- **Unfurl/embed suppression**: Slack link previews and Discord embeds suppressed via options
- **Editable image blocks (Slack)**: trailing `![alt](url)` → Block Kit `image` block whose URL swaps on `chat.update`; `{bust}` for cache-busting (see [above](#slack--thrds-slack--slck))
- **Native tables (Slack)**: Markdown pipe tables → Block Kit `table` blocks, read back as canonical Markdown tables; `<!-- table: wrap=… -->` per table (see [above](#slack--thrds-slack--slck))
- **Own reactions as desired state (Slack)**: a message's `<!-- reactions: … -->` line; `push` / `promote` converge your reactions to it, `pull` reads them back (see [above](#slack--thrds-slack--slck))
- **Real bullets (Slack)**: a message with a Markdown list goes out as `rich_text`, so its items show as bullets and numbers rather than literal hyphens (see [above](#slack--thrds-slack--slck))
- **Sender-override guard**: `username`/`icon_*` customization only works on bot tokens; `post` fails closed under a user (`xoxp-`) token instead of letting Slack silently drop the fields
- **Discord niceties**: system messages filtered from `list_messages`; `Bot ` token prefix auto-prepended
- **Metadata support**: Slack message metadata passthrough

### Types

```python
@dataclass
class SyncResult:
    thread_id: str          # thread_ts (Slack), thread channel ID (Discord), AT URI (Bluesky)
    message_ids: list[str]  # Per-message IDs
    actions: list[Action]   # What was done: Skip, Edit, Post, Delete

@dataclass
class Action:
    type: ActionType            # SKIP, EDIT, POST, DELETE
    index: int
    message_id: str | None
    content: str | None         # Desired text (POST, EDIT, SKIP)
    prior_content: str | None   # Previous text (EDIT, DELETE)
```

| `SyncOptions` | Default | Description |
|--------|---------|-------------|
| `dry_run` | `False` | Print actions without executing |
| `pace` | `0.0` | Seconds between mutating API calls |
| `jitter` | `0.0` | Random additional delay (0 to `jitter`) added to `pace` |
| `suppress_embeds` | `False` | Discord: suppress link previews |
| `suppress_unfurls` | `True` | Slack: suppress link previews |

### Upgrading from an early-2026 build

What changed for code pinned to a spring-2026 commit (`runsascoded/thrds@…`), found moving [hudcostreets/path] and [hudcostreets/nj-crashes] forward:
- **Install from `Open-Athena/thrds`:** `thrds @ git+https://github.com/Open-Athena/thrds@<sha>`.
- **Text already in Slack mrkdwn** (`*bold*`, `<url|text>`, `&gt;`): construct the client with `raw=True`. Early builds sent text verbatim; the default now reads it as Markdown, so `*bold*` would go out italic (`_bold_`) and `sync` would re-edit every such message.
- **Thread content reads back as Markdown:** `[text](url)`, `&` and emoji characters, not raw mrkdwn (`<url|text>`, `&amp;`, `:thread:`). Code that finds its own earlier message by its text should match the Markdown form. What goes out is unchanged.
- **Fakes of `ThreadClient`** (`thrds/protocol.py`) need the keyword arguments `sync` now passes, e.g. `images=` on `post` / `edit`.

## Used by

Python:
- [hudcostreets/nj-crashes] ([crashes.hudcostreets.org]) — a Slack thread per fatal crash, re-synced as the crash record is revised (`SlackClient.sync()`)
- [hudcostreets/path] ([path.hudcostreets.org]) — data-update notices in Slack (`SlackClient`, `Thread`)
- [Open-Athena/disky] — storage digests posted to Slack
- [runsascoded/watchy] ([gh.oa.dev]) — GitHub stars and follows posted to Slack
- [Open-Athena/marin-discord] — Discord summary threads (`DiscordClient.sync_linked()`)

TypeScript ([`@open-athena/thrds`][npm]):
- [Open-Athena/auth] ([auth.oa.dev]) — access-log activity threads, kept in place with `syncSlots`
- [Open-Athena/emoji-bot] — emoji digests, weekly threads and contributor leaderboards (`syncSlots` over Durable Object storage)
- [Open-Athena/disky] — a storage-usage card whose plot images are swapped in place every hour (`replaceFiles`)
- [hudcostreets/ctbk.dev] ([ctbk.dev]) — bike-share feed health alerts: the firing message, then a reply when it resolves (`sync`)

[ghpr]: https://github.com/runsascoded/ghpr
[ghpr-py]: https://pypi.org/project/ghpr-py/
[raw-spec]: specs/done/raw-mrkdwn-passthrough.md
[hudcostreets/nj-crashes]: https://github.com/hudcostreets/nj-crashes
[Open-Athena/marin-discord]: https://github.com/Open-Athena/marin-discord
[crashes.hudcostreets.org]: https://crashes.hudcostreets.org
[hudcostreets/path]: https://github.com/hudcostreets/path
[path.hudcostreets.org]: https://path.hudcostreets.org
[Open-Athena/disky]: https://github.com/Open-Athena/disky
[runsascoded/watchy]: https://github.com/runsascoded/watchy
[gh.oa.dev]: https://gh.oa.dev
[Open-Athena/auth]: https://github.com/Open-Athena/auth
[auth.oa.dev]: https://auth.oa.dev
[Open-Athena/emoji-bot]: https://github.com/Open-Athena/emoji-bot
[hudcostreets/ctbk.dev]: https://github.com/hudcostreets/ctbk.dev
[ctbk.dev]: https://ctbk.dev
[ts-branch]: https://github.com/Open-Athena/thrds/tree/ts
[npm]: https://www.npmjs.com/package/@open-athena/thrds
[editable-images]: https://github.com/Open-Athena/thrds/blob/ts/specs/done/editable-images.md
[chat-update]: https://docs.slack.dev/reference/methods/chat.update
[modifying-messages]: https://docs.slack.dev/messaging/modifying-messages
[demo]: https://thrds.oa.dev/g/ea0f99f3a90fb95527a596ec8d5e0416
[demo-edit]: https://thrds.oa.dev/g/ea0f99f3a90fb95527a596ec8d5e0416?b=77e3fb20bd0c5f1d90c3c8605b53202a26892692
[demo-gist]: https://gist.github.com/ea0f99f3a90fb95527a596ec8d5e0416
[versions-edit]: screenshots/versions-edit.png
[versions-slack]: screenshots/versions-slack.png
[versions-pull]: screenshots/versions-pull.png
[scrns]: https://www.npmjs.com/package/scrns
