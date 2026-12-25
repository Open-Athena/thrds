# Live e2e rehearsal / demo package

The 2026-08-19 promote fix was validated by hand-driving a throwaway session end-to-end against a real Slack workspace: `init -G` → `migrate` → `push` (fresh PEC) → `promote` into a bystander-laden thread (expect POST-only) → re-promote with edited content (expect scoped EDIT) → `slck thread` dump asserting bystanders byte-identical. That sequence is worth keeping as a first-class artifact:

1. **`slck demo` (or `thrds slack demo`)**: scripted version of the above in a throwaway PEC, printing each plan and asserting the invariants; archives its channel at the end. Doubles as the "kick the tires" experience for new users — they see push/pull/promote semantics live in their own workspace without touching anything real.
2. **Scheduled/on-demand e2e**: the same script as a rare cron (weekly?) or manual dispatch — not per-commit CI (it needs a real token and makes real API calls). Catches Slack-side behavior drift (API changes, mrkdwn rendering) that unit tests with fake transports cannot.

Sketch: `slck demo [--keep]` — creates `thrds/demo-<date>/`, no gist, runs the sequence, prints a scorecard, archives the PEC unless `--keep`.

## Status

Item 1 is built as designed below (`thrds/demo.py`, `slck demo`; tests: `tests/test_demo.py`). Live runs go to a test workspace's `#thrds-e2e`, a private channel holding Ryan and the `thrds` bot, made for this. The first live run (2026-12-23, self-DM staging, bot bystanders) passed 6/6 and left the channel and self-DM as it found them, apart from the two DMs `promote` sends from the bot. Step 6 then gained the bot's reactions (`specs/done/reactions.md` §2), and the second live run the same day, after the workspace's thrds app got the bot scope `reactions:write`, passed 7/7, again leaving the channel as it found it.

Differences from the design: the bystander check names what changed (`<ts> edited` / `<ts> deleted`). A test reintroduces the 2026-08-19 bug (promote without `only_ids`) and shows the demo catching it: promote plans `EDIT [0]` over your bystander reply.

Item 2 (scheduled or on-demand runs in CI) is not built. It would need a user token and a bot token for a workspace as CI secrets, which is Ryan's call. The spec was closed 2026-12-25 without it.

## Design

`slck demo [-k] [-s dm|pc] CHANNEL`

- `CHANNEL` is a scratch channel the token's user is in (`#thrds-e2e`). The demo posts there and deletes what it posted.
- `-s` stages the throwaway session in your self-DM (`dm`, the default: nothing new appears in the workspace) or in a private channel it creates and archives (`pc`).
- `-k/--keep` keeps everything afterwards: the posts, the staging, and the session dir, whose path is printed. A failed check keeps everything too, for debugging.

The sequence, each step printing what it did and the plan it ran:

1. **Bystanders.** In `CHANNEL`, the bot (`THRDS_SLACK_BOT_TOKEN`) posts a thread OP and a reply; then your token posts a reply outside any session. The 2026-08-19 incident damaged messages of that last kind. Without a bot token, your token posts the OP too, and the demo says the foreign bystander was skipped.
2. **Session.** In a new temp dir: `init -G -s <staging>`, one thread file of two messages, `push`. Check: the push planned exactly `POST [0]`, `POST [1]`.
3. **Promote into the bystanders' thread.** `promote -c CHANNEL -t <bystander OP>`, its plan checked before `-y`. Check: only `POST` actions (append-only), two of them.
4. **Re-promote an edit.** `reopen`, change message `[1]`, `push`, `promote -y`. Check: the plan is `SKIP [0]`, `EDIT [1]`, nothing else.
5. **Bystanders intact.** Read the thread back. Check: each bystander's ts, author and text are as posted in step 1, and the session's two messages follow them with the file's text.
6. **Round trip.** If the bot has `reactions:write`, it reacts 👍 to the session's first posted message and ✅ to its second. Then `pull`. Check: no content changes. If the bot reacted, check that `status` shows them as others' reactions: `👍 thrds; [1] ✅ thrds`, the bot's username taken from its own `auth.test`. Without that scope (the bot's documented setup is `chat:write` alone), the demo says so and skips this check.
7. **Cleanup** (skipped with `-k` or after a failed check): delete the session's two posts and your bystander reply (your token); the bot's reply, then its OP (bot token); `archive` the staging (a self-DM is cleared, a channel archived); remove the temp dir.

Output ends with a scorecard, one line per check (`✓` / `✗` and what differed); exit 1 if any check failed.

Implementation: `thrds/demo.py` runs the steps by invoking the CLI's own verbs in-process (from the session dir), so the demo exercises exactly what users run. Tests drive it against `tests/fake_workspace.py`, with a second view of the same workspace standing in for the bot.
