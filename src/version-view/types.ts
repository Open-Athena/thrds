/**
 * The version viewer's API (`slck versions`, Python's `thrds.versions` / `thrds.versions_view`): a session's
 * revisions, and semantic diffs between two of them (thread → message → block → word or table cell).
 */
import type { Changes } from "../versions/changes.js";
import type { Sync } from "../versions/session.js";

/** A segment's change: unchanged, removed (only in A), or added (only in B). */
export type Op = "eq" | "del" | "ins";

/** A thread's, message's, block's, row's or cell's change. */
export type ItemOp = "same" | "edit" | "ins" | "del";

export interface Style {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
}

/**
 * A `rich_text` inline element (text, link, emoji, user / channel / usergroup mention, broadcast) with its `op`.
 * `unicode` is a standard emoji's character; `prefix` marks a block's literal marker (`- `, `1. `, `## `).
 */
export interface Seg {
  op: Op;
  type: string;
  text?: string;
  style?: Style;
  url?: string;
  name?: string;
  unicode?: string;
  prefix?: boolean;
  user_id?: string;
  channel_id?: string;
  usergroup_id?: string;
  range?: string;
}

export interface TableCell {
  op: ItemOp;
  segs: Seg[];
}

export interface TableRow {
  op: ItemOp;
  header: boolean;
  moved: boolean;
  cells: TableCell[];
}

export interface TableDiff {
  cols: ItemOp[];
  aligns: (string | null)[];
  rows: TableRow[];
}

export interface ImageRef {
  url: string;
  alt: string;
}

/** Prose (`para`, `item`, `heading`, `quote`) carries `segs`; `code` `lang` + `lines`; `table`; `image` `a` / `b`; `rule` `md`. */
/** An `item` block's nesting `level` is `[before, after]` when it changed. */
export interface BlockDiff {
  op: ItemOp;
  kind: string;
  segs?: Seg[];
  /** On a removed or added prose block that pairs with a neighbor for word highlights: the inline diff between them. */
  words?: Seg[];
  /** The word ratio of an edited block's two sides, or of a removed/added pair with `words` (the engine's `scores`). */
  sim?: number;
  /** A removed block that moved to another message of the thread, by its index (`Differ.crossMoves`); its `words`,
   * when it changed on the way. */
  movedTo?: number;
  /** An added block that moved here from another message, by its index. */
  movedFrom?: number;
  level?: number | [number, number];
  lang?: string;
  lines?: { op: Op; text: string }[];
  table?: TableDiff;
  a?: ImageRef | null;
  b?: ImageRef | null;
  md?: string;
}

/** `sender` is `[before, after]` when it changed. */
export interface MessageDiff {
  op: ItemOp;
  sender: string | null | [string | null, string | null];
  icon: string | null;
  ids: string[];
  blocks: BlockDiff[];
}

/** A message in a thread diff: its index on each side, and whether its relative order changed. */
export interface AlignedMessage extends MessageDiff {
  a: number | null;
  b: number | null;
  moved: boolean;
}

export interface ThreadSide {
  index?: number | null;
  file?: string;
  state?: string | null;
  target?: string | null;
}

export interface ThreadEvent {
  type: "rename" | "renumber" | "state" | "target";
  from: string | number | null;
  to: string | number | null;
}

export interface ThreadDiff {
  slug: string;
  op: ItemOp;
  events: ThreadEvent[];
  messages: AlignedMessage[];
  before: ThreadSide;
  after: ThreadSide;
  error?: string;
}

export interface SnapshotDiff {
  a: string;
  b: string;
  layout?: [string, string];
  threads: ThreadDiff[];
  /** Custom emoji: name → the commit and file holding its image. */
  emoji: Record<string, { sha: string; file: string }>;
  summary: string;
}

export interface Revision {
  sha: string;
  parent: string | null;
  time: number;
  author: string;
  message: string;
  kind: string;
  refs: string[];
  summary: string;
  /** What it changed, against `since` if set, else its parent (`changes.ts`); absent from older servers. */
  changes?: Changes;
  /** A push's: the last sync with its target, which its `changes` are against (the empty tree for a first push). */
  since?: string;
  /** `WORKTREE`'s only: a hash of its files (`RawRevision.stamp`). */
  stamp?: string;
}

export interface Revisions {
  session: string;
  revisions: Revision[];
  /** User id → the name a mention of them shows (`thrds.yml`'s `user_names`, newest revision); absent from older
   * servers. */
  users?: Record<string, string>;
  /** The gist mirror's git remote (its branches show as `<gist>/<branch>`), or `null` without a gist. */
  gist?: string | null;
  /** Where Slack and the gist mirror stand against the newest version (`Session.sync`). */
  sync?: Sync;
}

export interface LinesFile {
  a: string | null;
  b: string | null;
  patch: string;
}

/** One version of a message: the commit that added or changed it, and its diff from the previous version. */
export interface HistoryVersion {
  sha: string;
  time: number;
  message: string;
  kind: string;
  slug: string;
  index: number;
  diff: MessageDiff;
}

/** Which side of a diff to show: both (inline changes), only A (before), or only B (after). */
export type Side = "both" | "a" | "b";

export type Mode = "rendered" | "split" | "lines";
export const MODES: Mode[] = ["rendered", "split", "lines"];

/** The body `post` would send for a message (`SlackClient.message_payload`): `text`, and `blocks` when it has any. */
export interface Payload {
  text: string;
  blocks?: Record<string, unknown>[];
  [k: string]: unknown;
}

/** A message as stored (`md`), and on a Slack session as `post` would send it (`payload`). */
export interface SnapMessage {
  md: string;
  sender: string | null;
  icon: string | null;
  ids: string[];
  /** Its reactions line's reactions (thrds.reactions): the session identity's own, which `push` converges. */
  reactions: string[];
  payload: Payload | null;
}

export interface SnapThread {
  slug: string;
  file: string;
  state: string | null;
  target: string | null;
  messages: SnapMessage[];
}

/**
 * `/api/messages/<sha>`: a revision message by message. `me` is the session repo's git user (the session's own
 * messages' name); `emoji` maps a custom emoji to its file at `sha`, `unicode` a standard one to its character.
 */
export interface Messages {
  sha: string;
  platform: string | null;
  me: string | null;
  emoji: Record<string, string>;
  unicode: Record<string, string>;
  threads: SnapThread[];
}

/** How one revision is drawn: the diff's own rendering, as Slack's thread pane, as stored Markdown, or as Block Kit. */
export type View = "compact" | "slack" | "source" | "blocks";
export const VIEWS: View[] = ["compact", "slack", "source", "blocks"];

/** Git's empty tree: the "before" of a root commit, which has no messages. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export const noMessages = (sha: string): Messages => ({ sha, platform: null, me: null, emoji: {}, unicode: {}, threads: [] });

/** A plan's step, drawable (`planJson`): its sides (`a`: what Slack has now, `b`: what would be sent) and their diff. */
export interface PlanAction {
  type: "skip" | "edit" | "post" | "delete" | "react";
  index: number;
  ts: string | null;
  content: string | null;
  prior: string | null;
  add?: string[];
  remove?: string[];
  a: SnapMessage | null;
  b: SnapMessage | null;
  diff: MessageDiff | null;
}

export interface PlanThread {
  slug: string;
  file: string | null;
  ts: string | null;
  actions: PlanAction[];
}

/** What `push` or `promote` would do (`/api/plan`, through `planJson`), computed from the files at `revision`. */
export interface Plan {
  kind: "push" | "promote";
  remote: string;
  channel: string;
  revision: string | null;
  stamp: string | null;
  threads: PlanThread[];
  deleted: { slug: string; ts: string | null }[];
  warnings: string[];
  notes: string[];
  /** What it would send, fingerprinted (`thrds.plans.plan_digest`): a push from the page sends it back. */
  digest?: string;
  me: string | null;
  emoji: Record<string, string>;
  unicode: Record<string, string>;
}

/** What a push from the page did (`POST /api/push`): `sent`, with what `slck push` printed; refused as `stale`, with
 * the plan as it is now; or `failed`, with why. */
export type PushOutcome =
  | { kind: "sent"; lines: string[] }
  | { kind: "stale"; error: string; plan: Plan }
  | { kind: "failed"; error: string; lines: string[] };

/** What a plan can be asked for: `push` to a staging-role remote, or `promote` of a thread with a target. */
export interface PlanCaps {
  push: string[];
  promote: string[];
  /** The remotes the page may push to itself: the session's self-DM staging, where the server allows writes. */
  send?: string[];
}

export interface PlanTarget {
  remote: string;
  slug?: string;
}
