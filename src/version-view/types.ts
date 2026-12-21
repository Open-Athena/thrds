/**
 * The version viewer's API (`slck versions`, Python's `thrds.versions` / `thrds.versions_view`): a session's
 * revisions, and semantic diffs between two of them (thread → message → block → word or table cell).
 */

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
}

export interface Revisions {
  session: string;
  revisions: Revision[];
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
