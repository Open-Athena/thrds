# nj-crashes: `sync` at `7486429` would edit 10 Slack messages that `41ca769` leaves alone

nj-crashes' daily Slack post (`njsp slack sync`, in `njsp/cli/slack/channel_client.py` `sync_crash`) calls `SlackClient(token, channel).sync(Thread(messages), thread_ts=…, dry_run=…, metadata=…)` per crash. Bumping its pin from `runsascoded/thrds@41ca769` to `Open-Athena/thrds@7486429`, a dry run over the last week of refreshes (6 crashes: ACCIDs 14425, 14780, 14818, 14977, 14978, 14979) plans:

| thrds | edit | skip |
|---|---|---|
| `41ca769` | 0 | 13 |
| `7486429` | 10 | 3 |

nj-crashes' messages are unchanged between the two runs, so each edit comes from how thrds compares (or renders) them. Two kinds:

1. **Markdown vs. wire mrkdwn (3 edits: 14977, 14978, 14979, message 0).** The `-` side is Markdown, the `+` side the same text as wire mrkdwn. Converting `**x**` → `*x*` and `[t](u)` → `<u|t>` on the `-` side makes them identical:
   ```
   -**Mon Dec 21 2026 3:02AM ([14979](https://github.com/…R54-R62))**: [Pennsauken Twsp](https://crashes.hccs.dev/c/camden/pennsauken) ([Camden County](https://crashes.hccs.dev/c/camden)), State Highway 130: 1 pedestrian deceased
   +*Mon Dec 21 2026 3:02AM (<https://github.com/…R54-R62|14979>)*: <https://crashes.hccs.dev/c/camden/pennsauken|Pennsauken Twsp> (<https://crashes.hccs.dev/c/camden|Camden County>), State Highway 130: 1 pedestrian deceased
   ```
2. **`>` vs. `&gt;` (7 edits: 14425 messages 0 and 2, 14780 messages 0 and 2, 14818 messages 0, 2 and 3).** These are the "Updated / Added / Deleted (date):" history replies, each quoting an earlier version as a blockquote. The `-` side has the line-leading `>`, the `+` side `&gt;`; everything else is identical:
   ```
   -Updated (20261222):
   -> *Sat Feb 21 2026 2:17AM (<https://github.com/…|14425>)*: <https://crashes.hccs.dev/c/burlington/westampton|Westampton Twsp> …
   +Updated (20261222):
   +&gt; *Sat Feb 21 2026 2:17AM (<https://github.com/…|14425>)*: <https://crashes.hccs.dev/c/burlington/westampton|Westampton Twsp> …
   ```
   If `&gt;` is what thrds would send, check it still renders as a blockquote and not a literal `>`. Either way the comparison should treat them as equal.

Even if both kinds render the same in Slack, each edit marks the message "(edited)". The daily re-syncs every crash in the last 7 days' refreshes, so the first run after the bump would touch every such thread. That includes messages months old (14425's are from February).

## Expected

`sync` plans no edit where the rendered message wouldn't change, i.e. it compares the remote and local text in one canonical form (Markdown vs. mrkdwn syntax, and `&gt;`/`&lt;`/`&amp;` entities).

## Repro

The nj-crashes worktree `<nj-crashes>/wt/thrds-bump` (branch `thrds-bump`, local commit `9c9fe6ac11` bumping the pin; not pushed). The dry-run logs are `tmp/dry-old.log` and `tmp/dry-new.log` there. The thrds at `7486429` is installed in `tmp/thrds-new`, so `PYTHONPATH` picks the version:

```bash
cd <nj-crashes>/wt/thrds-bump
args=$(git log --format=%H --grep="Refresh NJSP data" --since="7 days ago" | sed 's/^/-r /' | tr '\n' ' ')
# old (the venv's 41ca769):
PYTHONPATH=$PWD <nj-crashes>/.venv/bin/python -c "from njsp.cli.main import main; main()" slack sync -n -l tmp/crash-log.parquet $args
# new:
PYTHONPATH=$PWD/tmp/thrds-new:$PWD <nj-crashes>/.venv/bin/python -c "from njsp.cli.main import main; main()" slack sync -n -l tmp/crash-log.parquet $args
```

`-n` makes no Slack writes (it still reads the channel, `SLACK_CHANNEL_ID` from `<nj-crashes>/.envrc`). The "7 days ago" window moves, so the crash set will drift; to pin it, pass ACCIDs instead of `-r`: `slack sync -n -l tmp/crash-log.parquet 14425 14780 14818 14977 14978 14979`.

When a fixed thrds is on a branch, tell the crashes session (name `crashes`, or whichever session lists `<nj-crashes>`) the SHA. It will re-run both dry runs and land the bump once the new one plans no edits.
