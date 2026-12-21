# Self-DM threads as first-class staging (create, or adopt an existing draft)

## Status

Done (2026-12-21): implemented, unit-tested end to end against an in-memory workspace, and checked live in a self-DM (`specs/done/live-hardening-test-threads.md`).

- **Where staging lives** is a new `SessionState.staging_kind`. `None` (the default) means a private channel thrds created. `'dm'` means a DM. `'channel'` means an existing channel a thread was adopted from. `staging_label` names it in messages ("staging DM D…").
- **`slck init -s dm`** (alias `-s self`; `-s pc` is the default) resolves the self-DM with `SlackClient.self_dm()`, which is `conversations.open` with the token owner's id. A bot token is refused, since a bot has no self-DM. The session is a one-doc session like any `init`.
- **`slck init -f <link> NAME`** makes a per-thread session directly (no `migrate`):
  - NAME names both the session and its one thread, `01-NAME.md`, read back from Slack.
  - The thread's channel becomes staging; `-s pc` with `-f` is refused.
  - A link copied from a reply (`?thread_ts=…`) adopts its thread.
  - `_do_init` gained `state_fields` and a `populate` step for this. A failed `populate` removes the half-made dir, and the gist is seeded from the thread files.
- **`slck adopt -s -c CH -t TS SLUG`** (`--staging`; `-p`/`--pull` re-reads an existing file, keeping its frontmatter):
  - It refuses a reply ts (naming the root), any message that isn't yours (listed as `slck history` lists them), a thread outside the session's staging channel, a ts already staged as another slug, and `-T`.
  - The pointer is marked `adopted: true` (new `RemotePointer.adopted`).
  - Without `-p`, an existing file is kept, with a note when Slack's copy differs.
  - Adopting (and `init -f`) then runs a full `fetch`. Without one, the first `pull` after adopting is an ambiguous bootstrap ("no sync base") if Slack changed in between.
- **push / pull / fetch / diff / versions** needed no changes: a DM or adopted channel is just the staging remote's channel.
  - Changed messages are edited by ts, added replies posted, and the push gate refuses Slack-side drift.
  - When staging is one thrds didn't create, a `push` that would delete anything lists it and asks first: a reply past the end of a shortened file, or a thread whose file is gone. It finds them with a dry run of the same sync; `-y` skips the question. A thrds-made private channel keeps its silent terraform semantics. So does a one-doc session (a fresh `init -s dm`, before `migrate`): it can't adopt a thread, so its push deletes only messages it posted itself.
- **`archive`** never archives such staging (and a legacy `push -p` no longer auto-archives it). Instead it:
  - lists this token's messages in each staged thread, asks (`-y` skips), and deletes them, replies first;
  - drops each deleted thread's staging pointer, so a later push posts afresh;
  - keeps adopted threads unless `-a`/`--adopted`;
  - warns that threads never posted then have no copy in Slack, so a later `pull` would remove their files;
  - leaves `staging_archived` unset, since a DM can be reused.
- **`slck thread CH TS -m`** prints the thread as a thread file (`SlackClient.read_thread`, the same read-back as `pull`): `+++ @name` before others' messages, staging chrome removed.
  - Outside a session, `#slug` links and custom emoji aren't resolved.
  - A thread whose first message is someone else's is refused, since a thread file can't say that.
- **Scopes**: `im:history` to read the DM back, and `im:write` (for `conversations.open`) or `im:read` to find it: without `im:write`, `self_dm()` pages through `users.conversations` for the DM whose `user` is the token's own. Found in the live probe, whose token had `im:read` but not `im:write`. In the CLI docstring and the README's table.
- **Tests**:
  - `tests/test_self_dm_staging.py` runs the CLI against `tests/fake_workspace.py`, a `SlackClient` over an in-memory workspace that records every write. It covers init `-s dm` / `-f`, every adopt refusal, push edits / appends / confirmed and declined deletes / drift, pull of a Slack edit, `thread -m`, and archive with and without `-a`.
  - `tests/test_doc_sync.py::test_prod_sync_never_archives_a_staging_dm`.

Found along the way, and fixed during the live checks: the push gate named a thread whose file was deleted `<slug>.md` (`remotes.observe`), which the base's `NN-slug.md` didn't match, so `push` refused as if Slack had changed it. It now takes the name from the remote's tracking ref. The live checks also found that `pull` auto-adopted other sessions' threads from the shared self-DM (auto-adopt now runs only in staging thrds created), and that a composer's trailing space made every `push` re-edit a message (read-back now strips bodies).

The live probe below passed (scenarios 1, 4, 5, 6 and 8 of the hardening spec). Not checked: `conversations.open` with your own id, since the token had no `im:write`; the `im:read` fallback is what ran.

## Problem

Many people draft a post in their self-DM: it's private, needs no setup, and renders exactly as Slack will show the post. thrds can't use it:
- `push` only stages to a single-member private channel that `init` creates.
- `adopt` records an existing *prod* message; there's no equivalent for staging.

Motivating case (2026-12-20): an author hand-drafted a 4-message thread in their self-DM, then wanted an agent to iterate on it, with every version kept and each version landing back in that same thread, so the draft in Slack is always current. Then they wanted to `promote` it to the real channel. Every step had to be an ad-hoc script calling `SlackClient` directly:
- Reading the thread in: `slck thread` prints truncated raw text, not the session's Markdown.
- Writing a version back: there's no remote to push to.

Those scripts bypass the session's records (no remote-tracking ref, no message ts in `thrds.yml`), so afterwards `pull`, `diff` and `fetch` can't see the self-DM copy.

**Gap 5 of `specs/done/multi-thread-posts-and-capture.md` no longer applies.** It rejected the self-DM because, when drafting *by hand*, "several revisions each became a separate top-level DM, scrolling real history away, with no delete API".
- thrds edits in place (`chat.update`), so revisions don't pile up.
- A user token *can* delete the user's own messages, self-DM included (`chat.delete`; `slck rm` already does it).

What remains true: a DM can't be archived, and a session's threads sit among the user's other self-DM notes. That argues for keeping the private channel as an option for big multi-thread sessions. It doesn't argue against the self-DM as a first-class choice.

## Proposal

1. **`slck init --staging dm`** (or `-s self`) makes the session's staging remote the user's self-DM, resolved via `conversations.open` with the token owner's own user id.
   - `push` posts each thread's OP top-level there, with replies in its thread, and edits in place afterwards, exactly as in a staging channel.
   - The staging chrome (footer) works the same way.
2. **`slck adopt --staging -c CHANNEL -t TS SLUG`** takes an existing thread as SLUG's staging copy. The thread can be in the self-DM or any channel the token can read. The OP and replies must be the token owner's, because `chat.update` only edits your own messages; otherwise adopt refuses and names the foreign messages.
   - When `NN-slug.md` doesn't exist yet (or with `--pull`), it reads the thread into the file and commits it as `thrds: adopt`. That's the "pull my hand draft in" step.
   - `init` can take the same input in one go, e.g. `slck init --from <permalink>`.
3. **`push`, `pull`, `fetch`, `diff` and `versions`** treat a self-DM or adopted thread like any staging copy:
   - Changed messages are edited by ts. Added replies are posted at the end. A removed reply is deleted only after a confirmation that names it.
   - Drift checks apply: if Slack changed since the last fetch, `push` refuses, or offers `pull`.
   - Hand edits made in Slack come back as `thrds: pull` commits.
4. **`archive`** on self-DM staging offers to delete the session's staging messages (listing them, then asking). It never archives the DM. An adopted thread that predates the session is left alone unless the user says otherwise.
5. **`promote`** posts from local content, as today, whatever kind of staging exists.
6. **`slck thread CHANNEL TS -m`** prints a thread as session Markdown (OP and replies, `+++`-separated), using the same read-back as `pull`. It's useful on its own, and it's what adopt uses.

## Tests

- Unit (fake client):
  - `init --staging dm` resolves and records the DM.
  - push posts, then edits only the changed message (exactly one `chat.update`, with that ts);
  - an added reply is posted;
  - push refuses when Slack drifted;
  - adopt pulls the thread into the file;
  - a foreign message makes adopt refuse;
  - `thread -m` prints the exact Markdown.
- Live probe in a self-DM:
  - adopt a hand-drafted 4-message thread (bullets, a table, links);
  - edit one reply locally, push, and read it back byte-identical;
  - pull a hand edit made in Slack;
  - `archive` deletes only the session's own staging messages.

Pairs with `specs/done/slack-rich-text-lists.md`. Without it, pushing a hand draft that has bullets turns them into hyphens.
