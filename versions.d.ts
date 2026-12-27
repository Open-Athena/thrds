type El = Record<string, unknown> & {
    type: string;
};

type Align = "left" | "center" | "right" | null;

interface Block {
    kind: string;
    md: string;
    prefix: string;
    level: number;
    els: El[];
    lang: string;
    lines: string[];
    rows: string[][];
    aligns: Align[];
    url: string;
    alt: string;
}
/** `parse_blocks(md)`: cached, since the same message text recurs across commits (don't mutate the result). */
declare function parseBlocks(md: string): Block[];

/**
 * Alignment and the block, message, thread and snapshot diffs (`thrds.versions`), and `summary`.
 */

/** The pairing thresholds (`thrds.versions`' constants), as options. */
interface Thresholds {
    /** Two items that aren't equal pair as one edited item at this word ratio (`SIMILARITY`). */
    merge: number;
    /** …or when this share of the shorter one's words survive in the longer (`CONTAINMENT`)… */
    containment: number;
    /** …and the shorter one has at least this many words (`MIN_CONTAINED_WORDS`). */
    minContained: number;
    /** Removed and added prose blocks next to each other pair for word highlights at this word ratio
     * (`WORD_SIMILARITY`). */
    pair: number;
    /** Add `sim` (the word ratio of the two bodies) to each edited prose block, and each pair with `words`. Off by
     * default, so output matches the Python server's. */
    scores: boolean;
}
declare const DEFAULTS: Thresholds;
interface Message {
    md: string;
    blocks: Block[];
    sender: string | null;
    icon: string | null;
    ids: string[];
}
interface SnapThread {
    slug: string;
    index: number | null;
    file: string;
    messages: Message[];
    state: unknown;
    target: unknown;
    error: string | null;
}
interface Snapshot {
    sha: string;
    layout: "threads" | "doc" | "empty";
    threads: SnapThread[];
    emoji: Record<string, string>;
}
declare class Differ {
    readonly t: Thresholds;
    constructor(t?: Thresholds);
    private pairs;
    /** `_similarity(a, b)`: the word ratio when `a` and `b` pair as one edited item, else `null`. */
    similarity(a: string, b: string): number | null;
    private tableDiff;
    /** `block_diff(a, b, ws)`. */
    blockDiff(a: Block | null, b: Block | null, ws?: boolean): Record<string, unknown>;
    /** `_word_pairs(dels, inss)`: index pairs of a run's removed and added blocks that pair for word highlights. */
    private wordPairs;
    private attachWords;
    /** `message_diff(a, b, ws)`. */
    messageDiff(a: Message | null, b: Message | null, ws?: boolean): Record<string, unknown>;
    /** A message diff, and the blocks each of its block diffs is of (`null` on a side it isn't on). */
    private messageParts;
    /**
     * Blocks that moved between a thread's messages (a reply split off, two merged, a paragraph moved to another reply):
     * a block removed from one message and added to another (not the one removed and added at its place, a rewrite),
     * neither already paired for word highlights in its own.
     * Each such pair's removed block gets `movedTo` and its added one `movedFrom`, the other message's index (`b ??
     * a`, as the viewer labels it); when the two differ, both get `words`, the added one's diff against the removed one.
     * Identical blocks pair first, then the most similar (`similarity`, at least `MOVE_SIMILARITY`), each block in one
     * pair at most; a rewritten message's blocks only when identical (its own new version is what replaced them).
     */
    private crossMoves;
    /** `thread_diff(a, b, ws)`. */
    threadDiff(a: SnapThread | null, b: SnapThread | null, ws?: boolean): Record<string, unknown>;
    /** `diff(a, b, renamed, ws)`: snapshot `a` → `b`. */
    diff(a: Snapshot, b: Snapshot, renamed?: Record<string, string>, ws?: boolean): Diff;
}
interface Diff {
    a: string;
    b: string;
    threads: Record<string, unknown>[];
    emoji: Record<string, {
        sha: string;
        file: string;
    }>;
    layout?: [string, string];
    summary: string;
}
/** `summary(d)`: one line for a diff. */
declare function summary(d: Pick<Diff, "threads" | "layout">): string;

/**
 * What a diff changed, as a list a reader can scan: each message edited, added, removed or moved (by thread and
 * position; one added or removed whole by moving blocks, as a split or a merge), whole threads added or removed,
 * renames and reorders, and the first change's words. The viewer's rail
 * titles each revision with it (`specs/done/viewer-rail-legibility.md`); `bookkeeping` marks a diff that changed none of
 * those (state or target only, a layout change, or nothing).
 */

interface MessageChange {
    slug: string;
    /** The message's position, on its newer side (its older for a removal), as the viewer labels it: `[0]` the root. */
    index: number;
    /** `rewrite`: removed and added at one place (too changed to pair as an edit). `split`: added, all of it moved out
     * of message `other`; `merged`: removed, all of it moved into message `other` (`Differ.crossMoves`). */
    op: "edit" | "rewrite" | "ins" | "del" | "moved" | "split" | "merged";
    other?: number;
}
/** The first change's words, plain: added (`ins`) or, when a change only removes, removed (`del`). `before` and
 * `after` are the unchanged words either side, a few, "…" where there's more of the message. */
interface Snippet {
    op: "ins" | "del";
    before: string;
    text: string;
    after: string;
}
interface Changes {
    messages: MessageChange[];
    /** Threads added whole, with their message counts. */
    added: {
        slug: string;
        messages: number;
    }[];
    /** Threads removed whole. */
    removed: string[];
    renamed: {
        from: string;
        to: string;
    }[];
    /** Threads whose number (place in the session) changed. */
    reordered: string[];
    snippet: Snippet | null;
    bookkeeping: boolean;
    /** Bookkeeping, but not with whitespace counted: the files differ only in spacing. Set by `Session.timeline`. */
    wsOnly?: boolean;
}
/** A snippet's length, in characters, before it's cut at a word. */
declare const SNIPPET_CHARS = 60;
/** `d`'s changes; `users` names the ids its mentions carry (`thrds.yml`'s `user_names`). */
declare function changesOf(d: Pick<Diff, "threads">, users?: Record<string, string>): Changes;

/** The hunks of `a` → `b` (file texts), as `git diff` prints them. */
declare function hunks(a: string, b: string): string;
interface FilePatch {
    /** The old name; `null` for an added file. */
    a: string | null;
    /** The new name; `null` for a deleted file. */
    b: string | null;
    patch: string;
}
/** `git diff -M a b` for two trees (name → blob id), one patch per changed file, in git's order. */
declare function treeDiff(a: Record<string, string>, b: Record<string, string>, blob: (id: string) => string): FilePatch[];

/** Git's empty tree: the "before" side of a root commit. */
declare const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/** The working tree's pseudo-revision (`slck versions`, when session files differ from `HEAD`'s): first in the
 * revisions, its parent `HEAD`, its message `uncommitted changes` (`specs/viewer-pending-changes.md`). */
declare const WORKTREE = "WORKTREE";
/** A revision as people read it: a short sha, or `uncommitted` for the working tree. */
declare const revLabel: (sha: string) => string;
/** One commit, as a source gives it: `parent` its first parent (`null` for the root), `time` the committer time in
 * epoch seconds, `message` the subject line, `refs` the short names of the refs pointing at it. `WORKTREE` also has a
 * `stamp`, a hash of its files: its sha stays put while its files change, so caches keyed by sha key on this too. */
interface RawRevision {
    sha: string;
    parent: string | null;
    time: number;
    author: string;
    message: string;
    refs: string[];
    stamp?: string;
}
interface Revision extends RawRevision {
    kind: string;
}
/** Where a session's history comes from: a local repo through a server, or a gist cloned in the browser. */
interface Source {
    /** The commits reachable from `HEAD`, newest first, in topological order (`git log --topo-order HEAD`). */
    revisions(): RawRevision[];
    /** The regular files at commit `sha`: name → blob id (session repos are flat). */
    tree(sha: string): Record<string, string>;
    /** A blob's contents as text (UTF-8). */
    blob(id: string): string;
    /** The tracking refs (`refs/remotes/<name>`: `staging`, `prod`, the gist mirror's branch), each's commit and its
     * time, in or out of `HEAD`'s history; `staging`'s and `prod`'s trees are in `tree`. */
    remotes?(): Record<string, RemoteRef>;
}
interface RemoteRef {
    sha: string;
    time: number;
}
/** What a tracking remote last showed (`refs/remotes/<name>`) against the newest version. */
interface RemoteSync {
    name: "staging" | "prod";
    sha: string;
    /** When thrds last saw it change (the snapshot commit's time). */
    time: number;
    /** The newest version's changes to the threads the remote holds (drafts for `staging`, posted ones for `prod`)
     * since then: what a push would send. `bookkeeping` when they match, `wsOnly` too when their files differ in
     * spacing alone. */
    changes: Changes;
}
interface Sync {
    /** The gist mirror's branch; `behind`: how many commits on `HEAD`'s first-parent line are newer, `null` when it
     * isn't on that line. */
    gist: {
        ref: string;
        behind: number | null;
    } | null;
    remotes: RemoteSync[];
}
/** `commit_kind(subject)`: `init`, `push`, … for a `thrds: <verb>` subject; `thrds` for another `thrds:` one; else
 * `edit`. */
declare function commitKind(subject: string): string;
/** `parse_thread_filename(name)`: `NN-slug.md` → `[index, slug]`, else `null`. */
declare function parseThreadFilename(name: string): [number, string] | null;
type State = Record<string, unknown>;
interface SessionOptions extends Partial<Thresholds> {
    /** The doc a session whose `thrds.yml` isn't tracked (capture) keeps its threads in. */
    docHint?: string | null;
}
declare class Session {
    readonly source: Source;
    readonly differ: Differ;
    readonly docHint: string | null;
    private revs;
    private bySha;
    private readonly snaps;
    private readonly diffs;
    private readonly parsed;
    /** Trees no commit has (`sync`'s comparison bases), by a made-up key. */
    private readonly extra;
    constructor(source: Source, opts?: SessionOptions);
    private tree;
    /** The commits reachable from `HEAD`, newest first, each with its `kind`. */
    revisions(): Revision[];
    private revision;
    /** `resolve(rev)`: a full sha from a hex prefix or a `HEAD`, `HEAD~n`, `HEAD^` name (first parents only). */
    resolve(rev: string): string;
    /** `sha`'s first parent, or the empty tree for a root commit. */
    parent(sha: string): string;
    private loadState;
    /** `thrds.yml` (or legacy `thrds.json`) at commit `sha`; empty when the tree has neither. */
    state(sha: string): State;
    /** `thrds.yml`'s `user_names` at the newest revision: user id → the name Slack shows in a mention (`<@U…>`). A
     * display-only cache, like `channel_names`, that `push` and `pull` only add to, so the newest is the most complete
     * and serves every revision. */
    userNames(): Record<string, string>;
    /** The gist mirror's git remote (`thrds.yml`'s `gist_remote`, default `g`, newest revision), or `null` without a
     * gist. */
    gistRemote(): string | null;
    /** The session at commit `sha`. */
    snapshot(sha: string): Snapshot;
    private buildSnapshot;
    /** Thread slugs renamed from `a` to `b` (old → new), paired as `git diff -M` pairs files (`renames.ts`). */
    renames(a: string, b: string): Record<string, string>;
    /** `/api/lines`' `files`: `git diff -M a b`, one patch per changed file (`lines.ts`); `a` `null` is `b`'s
     * first parent. */
    lines(a: string | null, b: string): FilePatch[];
    /** `a` → `b`; `a` `null` is `b`'s first parent (the empty tree for a root commit). */
    diff(a: string | null, b: string, ws?: boolean): Diff;
    /**
     * `/api/revisions`' `revisions`: each with its `summary` against its first parent, and its `changes`: against its
     * first parent too, but for a `push`, against `since`, the last sync with the same target on its first-parent line
     * (a `push` or `pull` of it, or an `adopt`; the empty tree for a first push): what the push sent.
     */
    timeline(): (Revision & {
        summary: string;
        changes: Changes;
        since?: string;
    })[];
    /**
     * `/api/revisions`' `sync`: how far the gist mirror's branch is behind, and, for `staging` and `prod`, how the
     * newest version (the working tree's, if it differs) differs from what the remote last showed. A snapshot holds
     * only thread files, and often isn't in `HEAD`'s history, so each is compared as the newest version's tree with
     * the snapshot's copy of each thread the remote holds swapped in (or that thread's file removed, when the remote
     * hasn't got it): its `thrds.yml` pairs the messages as a push would.
     */
    sync(): Sync;
    /** Whether `a`'s and `b`'s files differ, and only in whitespace: a doubled space, or a trailing one the parser
     * drops before the diff sees it. */
    spacingOnly(a: string, b: string): boolean;
    /** `/api/snapshot/<sha>`: the snapshot in the diff's shape, every thread, message and block unchanged. */
    snapshotJson(sha: string): Record<string, unknown>;
    private chain;
    /** `/api/history`: message `index` of thread `slug` at `sha`, followed along `HEAD`'s first-parent chain: each
     * revision where it was added or changed, with its diff from the previous version. */
    history(sha: string, slug: string, index: number): Record<string, unknown>[];
}

interface MessagesOptions {
    /** The session repo's git `user.name`, which the `slack` view shows on the session's own messages. */
    me?: string | null;
}
/** `/api/messages/<sha>`: the session message by message, for the `slack`, `source` and `blocks` views. */
declare function messagesJson(session: Session, sha: string, opts?: MessagesOptions): Record<string, unknown>;
/** One step of a plan (`slck versions`' `/api/plan`, `thrds.plans`): `ts` the Slack message it acts on, `content`
 * what would be sent, `prior` what Slack has now (EDIT, DELETE). */
interface RawPlanAction {
    type: "skip" | "edit" | "post" | "delete" | "react";
    index: number;
    ts: string | null;
    content: string | null;
    prior: string | null;
    add?: string[];
    remove?: string[];
}
/** What `push` (`kind: "push"`, every thread) or `promote` (one thread) would do, computed from the files at
 * `revision` (`WORKTREE`, with its `stamp`, or `HEAD`'s sha). */
interface RawPlan {
    kind: "push" | "promote";
    remote: string;
    channel: string;
    revision: string | null;
    stamp: string | null;
    threads: {
        slug: string;
        file: string | null;
        ts: string | null;
        actions: RawPlanAction[];
    }[];
    deleted: {
        slug: string;
        ts: string | null;
    }[];
    warnings: string[];
    notes: string[];
    /** What it would send, fingerprinted: a push from the page returns it, and the server sends only if it still holds. */
    digest?: string;
}
/**
 * A plan made drawable. Each action gets its sides as `messagesJson` gives messages (`a`: what Slack has, `b`: what
 * would be sent; `null` where there's none), and `diff`, the two diffed as `history` diffs a message's versions
 * (`null` for a REACT). Actions are in message order (the plan lists them in the order the sync runs them: deletes
 * first). Also, like `messagesJson`, the emoji the messages use: custom ones from the files at the plan's revision.
 */
declare function planJson(session: Session, plan: RawPlan, opts?: MessagesOptions): Record<string, unknown>;
/** `/api/revisions`. */
declare const revisionsJson: (session: Session) => {
    revisions: (Revision & {
        summary: string;
        changes: Changes;
        since?: string;
    })[];
    users: Record<string, string>;
    gist: string | null;
    sync: Sync;
};
/** `/api/diff?a&b[&ws]`: `a` `null` (or empty) for `b`'s first parent. */
declare const diffJson: (session: Session, a: string | null, b: string, ws?: boolean) => Diff;
/** `/api/lines?b[&a]`. */
declare const linesJson: (session: Session, a: string | null, b: string) => {
    files: FilePatch[];
};

type EditOp = 
/** Replace message `index`'s body. */
{
    op: "set";
    index: number;
    body: string;
}
/** Message `index` becomes `body` up to `at`, and the rest of `body` a new message after it. */
 | {
    op: "split";
    index: number;
    body: string;
    at: number;
}
/** Message `index` and the next become one. */
 | {
    op: "join";
    index: number;
}
/** A new reply after message `index`, from the session's default sender. */
 | {
    op: "insert";
    index: number;
    body: string;
} | {
    op: "delete";
    index: number;
}
/** Swap message `index` with the one before (`by: -1`) or after (`by: 1`). */
 | {
    op: "move";
    index: number;
    by: -1 | 1;
};
/** An edit this file doesn't allow (an empty message, someone else's reply, a sender that can't be the OP's). */
declare class EditError extends Error {
}
/** What can be done to one message (`editOps`). */
interface MessageOps {
    /** Set its body, or split it. */
    edit: boolean;
    /** Join it with the next. */
    join: boolean;
    delete: boolean;
    up: boolean;
    down: boolean;
}
/** `text` with `e` applied. Throws `EditError` for an edit the file doesn't allow. */
declare function applyEdit(text: string, e: EditOp): string;
/** Each message's body, as the editor starts from it (what `parseThread` reads). */
declare const messageBodies: (text: string) => string[];
/** What can be done to each message of `text`. */
declare function editOps(text: string): MessageOps[];

interface ImageRef {
    alt: string;
    url: string;
    bust: boolean;
}

/**
 * The body `SlackClient.post` sends for a message (`thrds.slack.SlackClient.message_payload`, offline, with the
 * client's defaults): `text` as Slack mrkdwn (`thrds.mrkdwn.to_slack`), and `blocks` when the message has tables, lists
 * (`thrds.richblocks`), trailing images, or is too long for `text`. The version viewer draws its `slack` and `blocks`
 * views from it.
 */

interface PayloadOptions {
    /** Send lists as `rich_text` (`THRDS_RICH_LISTS`; on by default). */
    richLists?: boolean;
    /** A table's default wrapping (`table_wrap`). */
    tableWrap?: boolean;
    /** Cache-busting token for `{bust}` image URLs; defaults to the minute, as `bust_token` does. */
    bust?: string;
    /** The Slack file id for an uploaded image (`<path>#thrds_sha=<sha>`), which `post` would upload first. Offline it
     * defaults to `""`; the block's `alt_text` still carries the path. */
    fileId?: (ref: ImageRef) => string;
}
/** `message_payload(content)`: `text`, `blocks` when it has any, and the unfurl flags. Throws where `post` would
 * refuse the message (a table past Slack's limits, an image-only body, too many blocks). */
declare function messagePayload(content: string, opts?: PayloadOptions): Record<string, unknown>;

interface Rename {
    from: string;
    to: string;
    /** Git's similarity index, in percent. */
    similarity: number;
}
/** The files renamed from tree `a` to tree `b` (name → blob id), by destination name. */
declare function detectRenames(a: Record<string, string>, b: Record<string, string>, blob: (id: string) => string): Rename[];

/**
 * A diff as text, for `slck versions diff` (`thrds.versions.render_text`): each changed thread, its events, and each
 * changed message's blocks, as Markdown with git's word-diff marks (`[-removed-]{+added+}`).
 */

type Seg = El & {
    op: string;
};
/** Segments as Markdown with git's word-diff marks: `[-removed-]{+added+}`, one mark per run. */
declare function segsText(segs: Seg[]): string;
/** `render_text(d, full)`: unchanged blocks in a changed message show as `…` unless `full`. */
declare function renderText(d: Diff, full?: boolean): string;

/**
 * The version viewer's diff engine (`thrds.versions`, ported): from a session's commits and files, the JSON the
 * viewer's API serves. Runs in a browser, a Worker or Node; no I/O of its own.
 *
 *     const session = new Session(memorySource(raw), { merge: 0.5, pair: 0.2 });
 *     revisionsJson(session); session.snapshotJson(sha); messagesJson(session, sha, { me });
 *     diffJson(session, a, b, ws); linesJson(session, a, b); session.history(sha, slug, i);
 */

/** A session's history held in memory: `revisions` newest first, `trees` sha → name → blob id, `blobs` id → text. */
interface RawHistory {
    revisions: RawRevision[];
    trees: Record<string, Record<string, string>>;
    blobs: Record<string, string>;
    /** `Source.remotes`: the tracking refs; `staging`'s and `prod`'s trees are in `trees`. */
    remotes?: Record<string, RemoteRef>;
}
declare function memorySource({ revisions, trees, blobs, remotes }: RawHistory): Source;

export { type Changes, DEFAULTS, type Diff, Differ, EMPTY_TREE, EditError, type EditOp, type FilePatch, type Message, type MessageChange, type MessageOps, type MessagesOptions, type PayloadOptions, type RawHistory, type RawPlan, type RawPlanAction, type RawRevision, type RemoteRef, type RemoteSync, type Rename, type Revision, SNIPPET_CHARS, Session, type SessionOptions, type SnapThread, type Snapshot, type Snippet, type Source, type Sync, type Thresholds, WORKTREE, applyEdit, changesOf, commitKind, detectRenames, diffJson, editOps, hunks, linesJson, memorySource, messageBodies, messagePayload, messagesJson, parseBlocks, parseThreadFilename, planJson, renderText, revLabel, revisionsJson, segsText, summary, treeDiff };
