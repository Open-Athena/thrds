# Version viewer: rendered history and semantic diffs for a session

## Status

- **Phase 1, Python half: done**, then cut down when the diff went TS-only (2026-12-22): `thrds/versions.py` now only reads git (revisions, trees, blobs, `raw_json`) and runs the engine's command (`engine`); `thrds/versions_view/` serves the page, `/api/raw` and `/api/blob`; `thrds/versions_cli.py`: `versions` (serve), `versions log`, `versions diff`, the latter two through `node`. Registered on every platform group (`slck versions`, `thrds capture versions`, …).
- **Phase 1, viewer: done.** `src/version-view/` on `ts` (`a31fb52`): rail, `rendered` / `split` / `lines`, message history panel, URL state, keys. `scripts/sync-versions-bundle` vendors it (and since 2026-12-22 the engine's command, `engine.mjs`) into `thrds/versions_view/dist/`. Until the Python diff was retired it also regenerated the TS tests' fixture (`tests/fixtures/versions-diff.json`), now frozen. Checked in Chrome against a real session (rendered, split, lines, shift-click range, history panel, custom emoji images).
  - Unchanged threads collapse to their OP in `split` too, not only `rendered`.
  - `n` / `p` step through changed messages (rows in `split`, hunks in `lines`), and thread-level events where no message changed.
  - Extra keys: `h` (follow `HEAD` again), `w` (whitespace), `escape` (close the history panel).
  - With Vimium, keys need insert mode (`i`) or an exclusion for the viewer's host: Vimium's normal mode takes `j`, `k`, `n`, digits.
  - `lines` names files from `git diff --raw -z`: a binary file (a custom emoji's PNG) has no `---`/`+++` header to read a name from.
- Decisions so far:
  - The diff was computed in Python (decided 2026-12-19) until the TS port matched it; it's TS-only since 2026-12-22 (Phase 2 below).
  - Message identity: the ids `thrds.yml` records per remote (`msg_ts`, paired with our messages in order when the counts match) where both sides have one; otherwise LCS, then pairing within each run of differences at `difflib` ratio ≥ 0.5 over words, then equal leftovers as moves. A pair is `moved` when it falls outside one longest run of pairs in the same order. No stable per-message ids are written.
  - Blocks are what Slack shows: thrds sends headings, `---` and list markers as typed, so they render literally; only the trailing run of image lines becomes image blocks.
  - Kinds add `reorder`; any other `thrds: …` commit is `thrds`, anything else `edit`.
  - Snapshots read objects through one `git cat-file --batch` and cache parsed files by blob id: a 28-commit timeline went from 8.8 s to 0.3 s.
  - `versions` serves on 3079 (preview 3077, `rewrite review` 3078); `-O/--no-open`.

## Motivation

A session's git history (and its gist mirror) is the canonical record of how a post evolved. Today the only ways to read it are `git log -p` and the gist's revisions page, which both show line diffs of raw Markdown. That is the wrong unit for message composition:

- A one-word change in a long paragraph shows as a whole-line replacement.
- A table edit shows as a changed pipe row, not "cell (2, 3) went from X to Y".
- A thread renumber (`reorder`) or a migrate looks like whole files deleted and re-added.
- You can't see what a version looked like in Slack without pushing it.

Motivating case (Dec 2026): a 4-thread board post (an intro plus three threads, each ending in a proposed motion). It was drafted by hand in a self-DM, then moved into a `--no-gist` session: v1 is the hand-drafted text, and each later version is an agent's edits made on request. The author wants every version kept, to ask "what did the agent change in the third thread?", and to read the answer as rendered Slack messages with the edits marked. Line diffs should still be one click away.

## Goal

A read-only web view of a session's history:

- **Timeline**: every revision, with a one-line semantic summary (e.g. "w2: 2 messages edited · pto: +1 message"), its commit message, and badges for refs (`HEAD`, `staging`, `prod`, `upstream`).
- **Rendered diff**: the session as Slack would show it, with changed messages highlighted and word-level insertions and deletions inline.
- **Other diff modes**: side-by-side rendered (before | after), and raw line diffs per file (unified, GitHub-style).
- **Compare any two revisions**, defaulting to parent..revision.
- **Per-message history**: click a message to see just its versions ("this message went v2 → v3 → v5").

## Data model

**Revision**: one commit in the session repo. The gist's revisions are the same commits once pushed, so the gist mirror needs nothing new. Each revision has:

- `sha`, time, message.
- Refs pointing at it: `HEAD`, `refs/remotes/{staging,prod}`, `refs/heads/upstream`.
- A *kind*, from the `thrds: <verb>` commit-message prefix: `init`, `migrate`, `push`, `pull`, `fetch`, `promote`, `adopt`, `drop`, `reopen`, `archive`, `capture`. Anything else is a hand or agent edit.
  - `pull` commits carry changes made in Slack. The timeline should color them differently from local edits, because "someone edited it in Slack" and "I edited the file" are different events.

**Snapshot**: the session parsed at one revision.

```
Snapshot
  threads: [Thread]            # file order (NN- prefix), keyed by slug
Thread
  slug, file, state, target    # from thrds.yml: draft/ready/posted/dropped; {channel, thread_ts?}
  messages: [Message]          # split on `+++` (sender from `+++ as <name>` / `op_sender`)
Message
  blocks: [Block]              # paragraph, list, quote, code, table, image, divider/heading
  posted_ts?                   # when thrds.yml records one: a stable identity
```

The Python side already parses all of this (`threadfile`, `doc`, `state`, and the table read-back's canonical form), so in Phase 1 the server emits snapshots as JSON. The front end doesn't re-implement parsing until the hosted mode needs it (Phase 2).

**Pre-migrate history.** Revisions before `migrate` hold one whole doc with `=== slug` separators. The snapshot parser has to read both layouts, so history across a migrate shows "split into per-thread files" and not "everything deleted and re-added". `replay` already proves the two round-trip.

## Semantic diff

Computed between two snapshots A and B:

1. **Threads**, aligned by slug.
   - A file renumber (`reorder`) is an event, not a content change.
   - A slug rename shows as a rename when git's rename detection or `thrds.yml` ties the two together.
   - Added and dropped threads show whole.
   - `thrds.yml` changes to a thread are events: state, target, sender.
2. **Messages within a thread.**
   - Align by `posted_ts` where both sides have one.
   - Otherwise use an LCS over messages, pairing an unmatched deletion and insertion as *edited* when their similarity is above a threshold (e.g. `difflib` ratio ≥ 0.5).
   - Below the threshold they show as removed plus added.
   - A moved message shows as a move.
3. **Blocks within a message**: the same alignment, then:
   - Prose (paragraphs, list items, quotes): word-level diff, shown inline on the rendered message (`<ins>` / `<del>`).
   - Links: a changed URL counts as a change even when the link text is the same, and the href is shown on hover.
   - Tables: cell-level diff (changed cells highlighted, rows and columns added or removed). The comparison uses the canonical form, so re-padding a table isn't a change.
   - Code: line diff inside the block.
4. **Noise**: compare canonical forms, so whitespace and table padding never show. A "show whitespace" toggle reveals what was suppressed.

The diff is pure data (`SnapshotDiff`), separate from rendering. It's unit-tested on fixture snapshots with exact-equality assertions on the diff structure.

## Views

- **Left rail**: the timeline, newest first. Each row has a short sha, a relative time, the kind or commit message, the summary line, and ref badges. Selecting a row compares it with its parent; shift-select picks an arbitrary A..B.
- **Main pane**, in three modes:
  - `rendered`: B rendered as Slack would show it, with A→B changes marked inline. Unchanged threads are collapsed to their OP and expand on click.
  - `split`: A and B side by side, both rendered, scrolling together, aligned by message.
  - `lines`: per-file unified diffs of the raw Markdown and of `thrds.yml`.
- **Message history**: a popover or panel listing one message's distinct versions across the whole timeline, each rendered, with the diff to the previous one.
- **URL state** (`use-prms`): `?a=<sha>&b=<sha>&t=<slug>&m=<msg index>&mode=rendered|split|lines`. Any view can be linked.
- **Keys** (`use-kbd`):
  - `j` / `k`: move through revisions.
  - `n` / `p`: next / previous change within the current diff.
  - `1` / `2` / `3`: switch modes.
  - `/`: filter revisions.
  - `?`: show the shortcuts.
- Tooltips use `@floating-ui/react`; data fetching uses TanStack Query.

**Rendering** reuses the TS branch's `plan-view` components: `SlackMessage`, `BlockView`, `Mrkdwn` and `Emoji` already render a message "as Slack would", and `lineDiff` already exists. The new view should live beside it (`src/version-view/`) and share `style.ts`, so a rewrite plan and a version diff look the same.

## Phases

### Phase 1: local server (`slck versions`)

- `thrds <platform> versions [-p PORT] [-O/--no-open]`, plus a `slck versions` alias. It works in every session kind: Slack, Discord, capture, and `--no-gist`.
  - Local-only sessions are a main use case. Drafts that discuss pay, personnel or anything else not meant for a gist still get the viewer.
- It's served the same way as `rewrite review` and the Discord `preview`: a small Python HTTP server on `127.0.0.1`, with a vendored bundle built from the `ts` branch (`pnpm build:versions`, recorded in `BUNDLE_PROVENANCE`). Pick its own default port, not one of the existing ones.
- API, all read-only and computed from the local repo:
  - `GET /api/revisions`: the timeline (sha, time, message, kind, refs, summary).
  - `GET /api/snapshot/<sha>`: the snapshot JSON.
  - `GET /api/diff?a=<sha>&b=<sha>`: the `SnapshotDiff` JSON. Computed in Python so one implementation serves CLI and web; see the open questions.
  - Snapshots are content-addressed by sha, so the server can cache them forever, and the front end can mark them `staleTime: Infinity`.
- The view updates live as new commits land (poll `/api/revisions`, or use SSE), so an author can keep the page open while an agent iterates.

### Phase 2: hosted viewer for gist-mirrored sessions

- **Status** (2026-12-22):
  - Done: the TS engine (`@open-athena/thrds/versions`, `src/versions/` on `ts`, checked against Python-generated fixtures); the local page computes everything itself from `GET /api/raw` (commits, trees and blobs, polled by `ETag`; `py` `14d2bdc`, `ts` `93524bb`), behind `data.ts`'s `Api` (`engineApi`, or `httpApi` with `?compute=server` for the Python endpoints). Diffing every consecutive pair in five real sessions (13–56 commits each) took 0.35s in node.
  - Done: the Python diff is retired (`py` and `ts`, 2026-12-22). Before removing it, Python and TS agreed on every consecutive pair in five real sessions (246 diffs with and without whitespace, 5 timelines, 206 message dumps, history for every message at HEAD, and 246 text renderings; the only difference was `{bust}` images' per-minute cache token). `tests/test_versions.py`'s cases moved to `tests/versions/spec.test.ts`; the engine fixtures, recorded from Python, are goldens re-recorded by `scripts/update-engine-fixtures.mjs`. `slck versions log` / `diff` run `engine.mjs` (`timeline`, `diff`, `messages`) through `node`. The Markdown parser and `message_payload` stay in both languages: `test_the_viewer_draws_the_payload_push_sends` (Python) runs the vendored engine and checks its payloads against `SlackClient.message_payload` across every Markdown shape `push` handles.
  - Done: the hosted viewer (`site/` on `ts`, `ff194f6`; its `README.md` has routes, modes and deployments). One Worker with assets, `/g/<gist_id>` for the viewer and `/` for a paste box. `?src` picks the source: `git` (default: the page clones and computes), `raw` (the Worker clones, the page computes) or `api` (the Worker does both). `site/src/git.ts` builds the same raw history as Python's `/api/raw`. It matched on five real sessions, and so did the Worker's `/api/raw`, checked under `wrangler dev`. A gist's session is named by its `thrds.yml` `session_slug`. Tests run offline, with isomorphic-git and the Worker's `fetch` reading local repos through `git upload-pack`.
  - Done: the `oa` deployment, at https://thrds.oa.dev (`site/deployments/oa.json`, `pnpm site deploy oa`). It shows only `ryan-williams`' gists; others get a 403. Its Cloudflare token is thrds' own: Workers Scripts Edit on the OA account, Workers Routes Edit on `oa.dev`, kept as `CLOUDFLARE_API_TOKEN_OA` beside `CLOUDFLARE_ACCOUNT_ID_OA`.
  - Done: `slck open -v` (`--viewer`) opens the session's gist in the hosted viewer, at `$THRDS_VIEWER_URL/g/<gist_id>` (default https://thrds.oa.dev), so each org's sessions can point at their own deployment.
  - Done: the three modes compared on thrds.oa.dev (2026-12-23, a 28-revision session, Chrome from a home connection; first paint by LCP, Worker time from `pnpm site tail oa --format json`). `git` stays the default:
    - `git`: first paint 0.76s with an empty IndexedDB (a 14 KB pack), 0.62s warm (a 1 KB fetch). The Worker only relays: 0–1 ms CPU a request.
    - `raw`: first paint 0.36–0.50s. A poll costs the Worker 1–6 ms CPU. The polls re-sent the whole history until the Worker compared `If-None-Match` weakly, since Cloudflare weakens the `ETag` when it compresses (`ts` `a88b01c`); now each is a 300-byte revalidation.
    - `api`: first paint 0.31–1.06s. `/api/revisions` took 204 ms CPU in a fresh isolate (the engine runs there), 1 ms once that isolate has the session; diffs are cached by the browser for good. Too much for Workers' free plan (10 ms), so `api` needs a paid account.
  - Open: whether an OG image of a rendered revision is worth adding (it would need `api`'s server-side compute).
- A static site (Cloudflare Workers + Assets) at `/g/<gist_id>`. Nothing is stored server-side beyond Cloudflare's per-data-center cache.
- **Not through the REST API** (checked 2026-12-21): `GET /gists/{id}/commits` gives each revision's `version`, `committed_at`, `change_status` and `user`, but no commit message, so the timeline would lose its kinds (`thrds: push`, `pull`, …) and messages. It is also limited to 60 unauthenticated calls an hour.
- **Through git instead.** `https://gist.github.com/<id>.git` serves git's smart HTTP protocol (200 on `info/refs?service=git-upload-pack`) but sends no `Access-Control-Allow-Origin`, so a page can't read it directly. The Worker proxies exactly those two endpoints (`GET <id>.git/info/refs?service=git-upload-pack`, `POST <id>.git/git-upload-pack`) for an id of 20 or 32 hex digits, so it is not an open proxy. The page clones with isomorphic-git into IndexedDB: full history with messages, no token, no REST rate limit, and a later visit fetches only new commits.
- **The proxy's posture** (decided 2026-12-22): it's the viewer's backend, not a CORS proxy, and isn't offered as one. Purpose-built in the Worker rather than reusing `cors-prxy` (whose generic URL proxying, text-only bodies and open default CORS don't fit; its fixes are specced in that repo):
  - only the two read-only git endpoints, for a hex gist id;
  - no CORS headers at all: the page is same-origin, as is `wrangler dev`, so other sites' pages can't use it. Scripts gain nothing from it beyond Cloudflare's IPs, which a per-IP limit caps (Cloudflare's rate-limiting binding, not in-memory);
  - an owner allowlist per deployment (`OWNERS`). The Worker reads a gist's owner from where `gist.github.com/<id>` redirects, with no token. A found owner is kept for good, since owners don't change. A missing gist isn't kept, and a failed lookup is a 502 (as built; the plan had `GET /gists/{id}` with a GitHub token);
  - bodies streamed through, with only git's own request headers (no cookies or credentials), and `X-Content-Type-Options: nosniff`;
  - gist files served by the Worker carry a sandboxing CSP, so an SVG opened directly runs no script on the site's origin;
  - responses are cached for good only when every revision they read was named by its sha. A message's history runs on to HEAD, so it never is. The gist's head is asked of GitHub at most every 10 seconds per data center.
- **Both compute modes**, to compare load time, Worker CPU and cost: the page computes diffs itself from the cloned history, or the Worker clones (cached per commit, since commits are immutable) and serves the same `/api/*` JSON as the local server. The same TS engine runs in both.
- **TS-only engine** (decided and done 2026-12-22): `versions.py`'s diff is gone. The local `slck versions` server shrinks to serving raw data (revisions, files, the working tree), and the page computes diffs there too; `slck versions diff` runs the engine from a vendored JS bundle through `node`. The Markdown parser and `message_payload` stay in both languages (push needs them in Python), checked by shared fixtures.
- The page computes revisions, snapshots and diffs itself, behind the same interface as the local server's `/api/*` calls, so `main.tsx` reads from either source.
- Needs snapshot parsing and the diff in TS, by porting `threadfile` / `doc` splitting and the diff from Phase 1. Fixture snapshots shared between the Python and TS test suites keep the two in step. The port covers:
  - parsing: `md.parse_doc` / `parse_thread` (`+++` splits, frontmatter senders), `threadfile` names, the pre-migrate `=== slug` layout, `tableblock` (tables and `rich_text` inline elements), `imageblock`, the reactions line, and `thrds.yml`;
  - the diff: `align`, `difflib.SequenceMatcher`'s ratio (word pairing at 0.5, and 0.2 for stacked highlights), inline, table, block, message and thread diffs, `summary`, and per-message history;
  - renames: Python asks `git diff -M`; the port pairs a removed thread file with an added one by content similarity, so fixtures should keep to clear-cut renames;
  - the `slack` and `blocks` views' payloads (`SlackClient.message_payload`: mrkdwn, sections, lists, tables, image blocks);
  - the `lines` view, from a JS line diff in place of `git diff` (display only, so it needn't match git's hunks).
- `slck open` gains `--viewer`, which opens the hosted URL for the session's gist.
- Secret gists are readable by anyone with the id, so the viewer adds no exposure beyond the gist itself. It should say so on the page.

### Phase 3: other session kinds

- `ghpr` / `thrds github` clones (PR and issue bodies and comments) have the same shape: one "thread" per item, a message per comment.
- Discord, Bluesky and Mastodon sessions render through their own message components once those exist (see `specs/done/discord-preview.md`).

## Non-goals (for now)

- Editing in the viewer. The Discord `preview` already has edit-and-write-back.
  - A later "restore this version" action (write B's files, commit `thrds: restore <sha>`) is natural but out of scope here.
- Showing Slack's own edit history. Slack doesn't expose it; the `pull` commits are the closest record.
- Multi-session dashboards.

## Open questions

- **Message identity.** Messages that haven't been posted have no id, so a reorder plus an edit within one revision is ambiguous. Is similarity-based pairing good enough, or should thrds write a stable per-message id (an HTML comment, like the `<!-- table: … -->` style comments) at `push`?
- **Refs in the gist.** Should `push` and `fetch` also push the remote-tracking refs (`staging`, `prod`, `upstream`) to the gist, so the hosted viewer can show "live in staging / prod"? Gists are plain git repos, but whether extra refs survive there needs a probe.
- **Hosting.** Decided (2026-12-22): one deployment per org, like the emoji/odo/auth services, starting with `thrds.oa.dev`, from IaC as far as possible: a checked-in `deployments/<org>.json` per org that generates the Worker config, deployed with the project's own scoped Cloudflare token (never `wrangler login`). A gist-only viewer would work from a single deployment; per-org pays off once a deployment gates access by the org's login or holds org credentials (a Slack token for live state, a GitHub token for private repos). Still open: whether an OG image of a rendered revision is worth adding.
- **`--no-gist` sessions** (like the motivating case) have no gist, so the hosted viewer can't show them; they keep `slck versions`.
