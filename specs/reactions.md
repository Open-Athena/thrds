# Model reactions: self-reactions as desired state, others' as read-only mirror

thrds currently treats reactions only as a repost guard (`SenderChangePolicy.lose_reactions_ok`). They deserve first-class treatment, split by what the API permits:

## Status

- **§1 built** (2026-12-21), **checked live** (2026-12-22) in a self-DM: a line `one two` added both to the OP in order; changing it to `two eyes` planned and did `react [0] +eyes -one`, nothing else; reactions tapped in Slack read back on `pull` (onto the OP's line, and as a new line on a reply that had none), after which a push was a no-op; an empty line cleared the OP; and a reaction tapped after the last pull made the next real push refuse (`changed in staging since your last pull`) until pulled. One wrinkle: read-back writes no line for a message without reactions, so pushing an explicit empty line prints "Slack's stored copy differs from what was sent" once. `thrds/reactions.py` parses the line; `core.sync` converges after the content (`SyncOptions.reactions`, a `REACT` action); `SlackClient` reads its own reactions in `list_messages`, adds and removes them (`add_reaction`, `remove_reaction`), strips the line before anything is keyed by content (metadata, chrome, the chrome reconcile, promote's footer guard), and writes it back on read-back. Other platforms drop the line (`md.resolve_messages`). The version viewer's `slack` view draws the reactions as pills. Tests: `tests/test_reactions.py`, `test_a_reactions_line_is_listed_not_sent`, the "reactions line" case in `tests/version-view.test.tsx`.
- Differences from the proposal below:
  - **A message without the line keeps its reactions.** Only a line, even an empty one (`<!-- reactions: -->`), makes the set exact. Otherwise the first push after this landed would remove every reaction a user had tapped on their own messages, since no file listed them yet. `pull` writes the line for reactions tapped in Slack, so the file catches up.
  - **Read-back writes the line**, in Slack's spelling (`+1` for a `thumbsup` added), after a blank line. Spellings of one emoji compare equal, so that's not a change to push.
  - Only our own messages carry a line. Our reactions on others' replies aren't managed yet.
  - Plan lines read `react [i] +one -eyes`.
- **§2 built** (2026-12-21): `pull` records others' reactions on a posted thread's messages in its prod pointer (`thrds.yml`: `threads.<slug>.remotes.prod.reactions`, message ts → emoji name → usernames), from the messages it read anyway; a reaction with more users than Slack lists ends in `+N`. A thread this pull didn't read keeps its record. `status` gains a fifth column (`👍 alice, bob · 👀 dan; [1] ✅ carol`). Only prod is recorded: staging is the session's own channel or self-DM. Tests: `test_others_reactions_names_who_reacted`, `test_pull_records_others_reactions_in_the_prod_pointer`, `test_pull_records_others_reactions_on_the_posted_thread`, `test_status_shows_others_reactions_on_the_posted_messages`.
- **§3**: deferred (2026-12-21). Not needed for now; §1 and §2 stand on their own.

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

Moved from `specs/done/per-thread-model.md` (2026-11-28); not built. It needs the same `reactions:write` scope and OP-reaction reads as §1.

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
