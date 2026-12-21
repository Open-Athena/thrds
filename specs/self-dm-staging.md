# Self-DM threads as first-class staging (create, or adopt an existing draft)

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

Pairs with `specs/slack-rich-text-lists.md`. Without it, pushing a hand draft that has bullets turns them into hyphens.
