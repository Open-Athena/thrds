# Model reactions: self-reactions as desired state, others' as read-only mirror

thrds currently treats reactions only as a repost guard (`SenderChangePolicy.lose_reactions_ok`). They deserve first-class treatment, split by what the API permits:

## Status

- **§1 built** (2026-12-21), **checked live** (2026-12-22) in a self-DM: a line `one two` added both to the OP in order; changing it to `two eyes` planned and did `react [0] +eyes -one`, nothing else; reactions tapped in Slack read back on `pull` (onto the OP's line, and as a new line on a reply that had none), after which a push was a no-op; an empty line cleared the OP; and a reaction tapped after the last pull made the next real push refuse (`changed in staging since your last pull`) until pulled. One wrinkle: read-back writes no line for a message without reactions, so pushing an explicit empty line prints "Slack's stored copy differs from what was sent" once. `thrds/reactions.py` parses the line; `core.sync` converges after the content (`SyncOptions.reactions`, a `REACT` action); `SlackClient` reads its own reactions in `list_messages`, adds and removes them (`add_reaction`, `remove_reaction`), strips the line before anything is keyed by content (metadata, chrome, the chrome reconcile, promote's footer guard), and writes it back on read-back. Other platforms drop the line (`md.resolve_messages`). The version viewer's `slack` view draws the reactions as pills. Tests: `tests/test_reactions.py`, `test_a_reactions_line_is_listed_not_sent`, the "reactions line" case in `tests/version-view.test.tsx`.
- Differences from the proposal below:
  - **A message without the line keeps its reactions.** Only a line, even an empty one (`<!-- reactions: -->`), makes the set exact. Otherwise the first push after this landed would remove every reaction a user had tapped on their own messages, since no file listed them yet. `pull` writes the line for reactions tapped in Slack, so the file catches up.
  - **Read-back writes the line**, in Slack's spelling (`+1` for a `thumbsup` added), after a blank line. Spellings of one emoji compare equal, so that's not a change to push.
  - Only our own messages carry a line. Our reactions on others' replies aren't managed yet.
  - Plan lines read `react [i] +one -eyes`.
- **§2 built** (2026-12-21), **checked live** (2026-12-23) by `slck demo` in `#thrds-e2e`, once the workspace's thrds app had the bot scope `reactions:write`: the bot reacted 👍 and ✅ to a promoted thread's two messages; `pull` then recorded them and changed no content; and `status` showed `👍 thrds; [1] ✅ thrds`. That step is now part of the demo (`specs/done/live-e2e-demo.md`). `pull` records others' reactions on a posted thread's messages in its prod pointer (`thrds.yml`: `threads.<slug>.remotes.prod.reactions`, message ts → emoji name → usernames), from the messages it read anyway; a reaction with more users than Slack lists ends in `+N`. A thread this pull didn't read keeps its record. `status` gains a fifth column (`👍 alice, bob · 👀 dan; [1] ✅ carol`). Only prod is recorded: staging is the session's own channel or self-DM. Tests: `test_others_reactions_names_who_reacted`, `test_pull_records_others_reactions_in_the_prod_pointer`, `test_pull_records_others_reactions_on_the_posted_thread`, `test_status_shows_others_reactions_on_the_posted_messages`.
- **§3 built** (2026-12-22). **Checked live** the same day in a self-DM, without a bot token (so commands were off): `slck retarget` aimed a draft at a channel and rewrote its staged chrome line; a 🟢 tapped on the staged OP (Slack's name: `large_green_circle`) made `slck watch -o` print the promote plan and ask, and answering `n` posted nothing, recorded `mark: ready` and moved the thread to `ready`; a second poll did nothing; and a push dry run planned no change to the 🟢. **Commands checked live** 2026-12-23, with the workspace's thrds bot token, in a self-DM-staged throwaway session targeting `#thrds-e2e`. Each command was a reply posted by `slck post -t`, as typed text with no metadata. The first poll recorded the bot user (`thrds: watch: the app bot user is …`). `retarget <#C…>` retargeted the thread and rewrote its staged chrome line. `pull` then left every command reply out of the file, and a push dry run planned nothing. `frobnicate now` was reported as "not a command" and recorded. A second poll did nothing. `push` answered `n` posted nothing; a second `push` answered `y` promoted the thread to `#thrds-e2e`. `archive` answered `y` listed and deleted the session's 6 staging messages (the OP and the 5 command replies) from the self-DM. The same check found `promote`'s DM failing on every path with `channel_not_found`: its permalink lookup used the client's `""` channel. Fixed in `4f2cf3f`; a re-promote then sent the DM. `slck watch` (`thrds/watch_cli.py`) polls each staged thread with one `conversations.replies` read and acts on what `thrds/watch.py` finds there: commands newer than the thread's bookmark, oldest first, then a change of the OP's ready mark. Tests: `tests/test_watch.py` (parsing, the poll loop's backoff, and the verbs end to end against `FakeWorkspace`, which gained reactions and `conversations.archive`).
- Decisions:
  - **Confirmation is the watcher's terminal**: 🟢 and `@thrds push` both run `slck promote <slug>` without `-y` (`_promote`, factored out of the verb): the same plan preview, the same re-promote gate, then `Apply this plan? [y/N]`. `watch` has no `-y`, and a declined or unanswered prompt (EOF) posts nothing. `@thrds archive` asks too, even for a staging PC, which `slck archive` archives without asking.
  - **Before arming, staging must match the file**: a promote posts the thread's file, but a 🟢 approves what's staged. If the two differ (messages and authors; frontmatter, senders and reactions lines aside), the watcher refuses and says to `pull` or `push` first. While the OP carries 🔴, `push` is refused; 🔴 wins over 🟢 when both are there.
  - **The bot user comes from `THRDS_SLACK_BOT_TOKEN`** (`@ThrdsBot` below is the app's bot user, display name `thrds`; the docs write `@thrds`): `auth.test` on the app's bot token names its user exactly, with no scope and no name matching; the CLI's own user token says nothing about the app. `watch` records it in `thrds.yml` (`bot_user`), so `pull` and `push` know it offline. Without the token and nothing recorded, commands are off and the reactions still work.
  - **Who may act**: anyone who can react or reply in the staging channel (usually private: a PC thrds made, or your self-DM); every publish and archive still waits for the terminal. Each event is logged with who did it.
  - **Commands map onto verbs**: `push` → `promote` (in a staging thread "push" can only mean publishing it), `retarget` → `slck retarget`, `archive` → `slck archive` (its pending-threads gate included; the watch ends once staging is gone). `retarget` had no CLI counterpart, only a chrome-line edit; it's now a verb, `slck retarget <slug> <destination>`, taking a `#channel`, an id, Slack's `<#C…|name>` mention, or a link to a channel or a message (its thread). It records the target and re-renders the chrome line on the staged OP from its live body (`SlackClient.restage_chrome`), because `pull` reads a draft's chrome line back as its target and would otherwise undo it. A posted or dropped thread can't be retargeted (`reopen` first). Unknown commands are reported and skipped.
  - **The controls stay out of the draft**: a command is a reply typed in Slack (no metadata) that starts with `<@bot_user>`. Staging reads and syncs (`SlackClient._staging_controls`) treat it as someone else's message, so `pull` leaves it out of the file and `push` neither edits nor deletes it, and treat the OP's 🟢 / 🔴 as not your own reactions, so `pull` doesn't write your 🟢 into the OP's reactions line (where a promote would add it to the posted message) and `push` neither removes it nor adds one listed there. A poll that wants 🟢 / 🔴 on its OP gets them at promote, not in staging.
  - **Idempotency**: each thread's staging pointer holds two bookmarks, `mark` (the ready mark last acted on: `ready` / `draft`) and `watched` (the newest command reply handled). An event is recorded after it's handled, declined or refused, and committed (`thrds: watch <slug>: …`); a mark is edge-triggered, so re-arming means removing 🟢 and tapping it again (or `@thrds push`). A transient Slack failure mid-event leaves it unrecorded, to be tried again. There's no baseline at the first watch: a 🟢 or command made before any watcher ran is acted on (still behind the prompt).
  - **Cadence**: every 20 s (`-i`), one read per staged thread. `SlackClient` already waits out each 429's `Retry-After` (four attempts); a poll that still fails on a rate limit, a 5xx or the network doubles the interval, up to 10 min, and a clean poll resets it. Any other failure ends the watch. `-o` polls once.
- Left out: acknowledging a command in Slack (a reaction or reply from the watcher), and commands written outside a thread (a top-level message in staging). Terminal threads are polled for commands (`push` re-promotes a posted thread in place; `archive` usually comes once all are done), but their 🟢 / 🔴 are ignored.
- **Closed** 2026-12-25: §1–§3 are built and checked live; what's left out stays as listed above.

## 1. Own reactions = desired state (push/promote converges them)

`reactions.add`/`reactions.remove` are self-scoped — you can only manage your own. That is exactly the reaction-poll use case: seed `1️⃣…9️⃣` on a poll message, iterate on the set while drafting, and have push/promote apply it automatically instead of hand-tapping nine emoji after every repost.

- **File syntax**: per-message trailing directive, invisible in rendered md:

      <!-- reactions: one two three white_check_mark -->

  HTML comments don't render in gists, are unambiguous to parse, and are stripped before the wire text. Accept Slack emoji names and/or unicode glyphs (the `emoji` dep already maps both ways).
- **Sync**: after content converge, converge each message's self-reaction set — add missing in listed order (fresh messages therefore display in seed order), remove extras. Idempotent; dry-run lists `REACT +one -two` actions in the plan preview.
- **Scopes**: needs `reactions:write` (new); `reactions:read` is already used by the repost guard.

## 2. Others' reactions = read-only mirror (pull records them)

Foreign reactions can't be pushed, but they're often the *record* — the 2026-08-19 promote incident permanently lost the 👍 approvals on a deleted message; a mirror would have preserved at least the evidence. On `pull`, store observed reactions (name → count, and user list for small counts) per posted message in `thrds.json` (not in the content files — they're not desired state). Surface them in `status` output.

## 3. Ready-state on the OP: reactions, and `@ThrdsBot` for anything with arguments

Moved from `specs/done/per-thread-model.md` (2026-11-28). Built 2026-12-22 as `slck watch`; see Status. It reads the OP's reactions with the thread, as §1 does, and writes none.

Two complementary controls, because they're good at different things.

**Reactions** carry one bit of state, out-of-band from content, so they never pollute the doc or risk leaking into prod, and a human can set them by hand:

- 🔴 draft / not ready
- 🟢 ready to push

Reactions attach to the thread's **OP**. 🟢 should **arm, not fire** — the watcher resolves destination + body and asks for confirmation. An accidental tap must never publish.

**Mentions** take arguments, which reactions can't:

```
@ThrdsBot push
@ThrdsBot retarget #marin-eng
@ThrdsBot retarget <permalink>     # rebase this draft onto another thread
@ThrdsBot archive
```

Posted as replies in the staging thread, so the instruction itself is visible history. Support both and let people use whichever fits their habits.

No hosted bot required: a `thrds slack watch` poller keeps this a CLI with no infra to run.

## Non-goals

- Re-creating foreign reactions after a repost (impossible).
- Treating reactions as message *content* for diff purposes — content sync and reaction sync stay separate phases.
