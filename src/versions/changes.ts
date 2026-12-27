/**
 * What a diff changed, as a list a reader can scan: each message edited, added, removed or moved (by thread and
 * position; one added or removed whole by moving blocks, as a split or a merge), whole threads added or removed,
 * renames and reorders, and the first change's words. The viewer's rail
 * titles each revision with it (`specs/done/viewer-rail-legibility.md`); `bookkeeping` marks a diff that changed none of
 * those (state or target only, a layout change, or nothing).
 */
import type { Diff } from "./diff.js";
import type { El } from "./inline.js";

export interface MessageChange {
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
export interface Snippet {
  op: "ins" | "del";
  before: string;
  text: string;
  after: string;
}

export interface Changes {
  messages: MessageChange[];
  /** Threads added whole, with their message counts. */
  added: { slug: string; messages: number }[];
  /** Threads removed whole. */
  removed: string[];
  renamed: { from: string; to: string }[];
  /** Threads whose number (place in the session) changed. */
  reordered: string[];
  snippet: Snippet | null;
  bookkeeping: boolean;
  /** Bookkeeping, but not with whitespace counted: the files differ only in spacing. Set by `Session.timeline`. */
  wsOnly?: boolean;
}

/** A snippet's length, in characters, before it's cut at a word. */
export const SNIPPET_CHARS = 60;
/** How much unchanged text a snippet keeps either side of its change. */
const CONTEXT_CHARS = 20;

type Obj = Record<string, any>;
type Seg = El & { op: string };

const squash = (s: string): string => s.replace(/\s+/g, " ");

type Plain = (el: El) => string;

/** An element as a reader sees it: a mention as `@name` (`users`' name for the id, else the id), a channel as
 * `#id`, an emoji as `:name:`, a link as its text. */
const plainWith =
  (users: Record<string, string>): Plain =>
  (el) => {
    switch (el.type) {
      case "text":
        return el.text as string;
      case "link":
        return (el.text as string | undefined) || (el.url as string);
      case "emoji":
        return `:${el.name as string}:`;
      case "user":
        return `@${users[el.user_id as string] ?? (el.user_id as string)}`;
      case "usergroup":
        return `@${el.usergroup_id as string}`;
      case "channel":
        return `#${el.channel_id as string}`;
      case "broadcast":
        return `@${el.range as string}`;
      default:
        return typeof el.text === "string" ? el.text : "";
    }
  };

/** `text` cut to `SNIPPET_CHARS` at a word, and whether it was. */
function cut(text: string): [string, boolean] {
  const s = squash(text).trim();
  if (s.length <= SNIPPET_CHARS) return [s, false];
  const at = s.lastIndexOf(" ", SNIPPET_CHARS);
  return [s.slice(0, at > SNIPPET_CHARS / 2 ? at : SNIPPET_CHARS).trimEnd(), true];
}

/** The end of `text` (`end`) or its start, about `CONTEXT_CHARS` of it at a word, "…" marking the rest. */
function context(text: string, end: boolean): string {
  const s = squash(text);
  if (s.trim().length <= CONTEXT_CHARS) return end ? s.trimStart() : s.trimEnd();
  if (end) {
    const at = s.indexOf(" ", s.length - CONTEXT_CHARS);
    return "…" + s.slice(at < 0 ? s.length - CONTEXT_CHARS : at);
  }
  const at = s.lastIndexOf(" ", CONTEXT_CHARS);
  return s.slice(0, at < 0 ? CONTEXT_CHARS : at) + "…";
}

/** `text` as a snippet, its words cut to `SNIPPET_CHARS`; `more` adds "…" after. */
function snippet(op: "ins" | "del", text: string, more: boolean, before = ""): Snippet | null {
  const [t, cutOff] = cut(text);
  return t === "" ? null : { op, before, text: t, after: more || cutOff ? "…" : "" };
}

/** Segments' first run of added words (else of removed ones), with a few of the side's unchanged words around it. */
function segsRun(segs: Seg[], plain: Plain): Snippet | null {
  for (const op of ["ins", "del"] as const) {
    const i = segs.findIndex((s) => s.op === op);
    if (i < 0) continue;
    let j = i;
    while (j < segs.length && segs[j]!.op === op) j++;
    const raw = squash(segs.slice(i, j).map(plain).join(""));
    const [text, cutOff] = cut(raw);
    if (text === "") continue;
    const side = (xs: Seg[]) => xs.filter((s) => s.op === "eq" || s.op === op).map(plain).join("");
    // The run's own edge spaces (a word's token keeps the space after it) go to the words either side.
    let before = context(side(segs.slice(0, i)), true);
    let after = cutOff ? "…" : context(side(segs.slice(j)), false);
    if (raw.startsWith(" ") && before !== "" && !before.endsWith(" ")) before += " ";
    if (raw.endsWith(" ") && after !== "" && after !== "…" && !after.startsWith(" ")) after = " " + after;
    return { op, before, text, after };
  }
  return null;
}

/** A changed block's first changed words. */
function blockRun(blk: Obj, plain: Plain): Snippet | null {
  const whole = blk.op === "ins" || blk.op === "del" ? (blk.op as "ins" | "del") : null;
  if (blk.segs !== undefined) return segsRun((blk.words ?? blk.segs) as Seg[], plain);
  if (blk.lines !== undefined) {
    const lines = blk.lines as { op: string; text: string }[];
    const line = lines.find((l) => l.op === "ins") ?? lines.find((l) => l.op === "del");
    return line === undefined ? null : snippet(line.op as "ins" | "del", line.text, lines.length > 1);
  }
  if (blk.table !== undefined) {
    const row = (blk.table.rows as Obj[]).find((r) => r.op !== "same");
    if (row === undefined) return null;
    const text = (row.cells as Obj[]).map((c) => (c.segs as Seg[]).filter((s) => s.op !== (row.op === "del" ? "ins" : "del")).map(plain).join("")).join(" | ");
    return snippet(row.op === "del" ? "del" : "ins", text, true, "…");
  }
  if (blk.kind === "image") {
    const side = (blk.b ?? blk.a) as { alt: string; url: string };
    return snippet(blk.b === null ? "del" : "ins", side.alt || side.url, false);
  }
  return whole === null ? null : snippet(whole, String(blk.md ?? ""), false);
}

/** A changed message's first changed words: an added or removed message's start, an edit's first added run (its
 * first removed one if it only removes). */
function messageRun(m: Obj, plain: Plain): Snippet | null {
  const blocks = m.blocks as Obj[];
  let removed: Snippet | null = null;
  for (const [i, blk] of blocks.entries()) {
    if (blk.op === "same") continue;
    const s = blockRun(blk, plain);
    if (s === null) continue;
    if (m.op !== "edit") return { ...s, after: s.after || (i < blocks.length - 1 ? "…" : "") };
    if (s.op === "ins") return s;
    removed ??= s;
  }
  return removed;
}

/** `d`'s changes; `users` names the ids its mentions carry (`thrds.yml`'s `user_names`). */
export function changesOf(d: Pick<Diff, "threads">, users: Record<string, string> = {}): Changes {
  const out: Changes = { messages: [], added: [], removed: [], renamed: [], reordered: [], snippet: null, bookkeeping: false };
  const plain = plainWith(users);
  // The snippet: the first change's words that add something (an added message's opening, an edit's added words),
  // else the first that remove.
  const first = (m: Obj) => {
    if (out.snippet?.op === "ins") return;
    const s = messageRun(m, plain);
    if (s !== null && (out.snippet === null || s.op === "ins")) out.snippet = s;
  };
  for (const t of d.threads as Obj[]) {
    const ms = t.messages as Obj[];
    if (t.op === "ins" || t.op === "del") {
      if (t.op === "ins") out.added.push({ slug: t.slug, messages: ms.length });
      else out.removed.push(t.slug);
      if (ms.length) first(ms[0]!);
      continue;
    }
    for (const e of t.events as Obj[]) {
      if (e.type === "rename") out.renamed.push({ from: e.from, to: e.to });
      else if (e.type === "renumber") out.reordered.push(t.slug);
    }
    // Messages added whole from another, unchanged (a split), or removed whole into one (a merge): the other, by index.
    const wholly = new Map<Obj, { op: "split" | "merged"; other: number }>();
    for (const m of ms) {
      const key = m.op === "ins" ? "movedFrom" : m.op === "del" ? "movedTo" : null;
      const moved = key !== null && m.blocks.every((b: Obj) => b[key] !== undefined && b.words === undefined);
      const others = moved ? [...new Set(m.blocks.map((b: Obj) => b[key!] as number))] : [];
      if (others.length === 1) wholly.set(m, { op: m.op === "ins" ? "split" : "merged", other: others[0] as number });
    }
    const partners = new Set([...wholly.values()].map((w) => w.other));
    // An edit that only moved blocks to or from such a message is said by that message's entry.
    const onlyMoves = (m: Obj, index: number) =>
      m.op === "edit" &&
      !Array.isArray(m.sender) &&
      partners.has(index) &&
      m.blocks.every((b: Obj) => b.op === "same" || ((b.movedTo ?? b.movedFrom) !== undefined && b.words === undefined));
    const changed: (MessageChange & { m: Obj })[] = [];
    for (const m of ms) {
      const index = (m.b ?? m.a) as number;
      const op = m.op === "same" ? (m.moved ? "moved" : null) : (m.op as MessageChange["op"]);
      if (op === null || onlyMoves(m, index)) continue;
      const w = wholly.get(m);
      changed.push(w === undefined ? { slug: t.slug, index, op, m } : { slug: t.slug, index, op: w.op, other: w.other, m });
    }
    for (const [i, c] of changed.entries()) {
      // A removal and an addition at one place read as one rewrite, its snippet the added words.
      const pair = changed.find((o, j) => j !== i && o.index === c.index && ((c.op === "del" && o.op === "ins") || (c.op === "ins" && o.op === "del")));
      if (pair !== undefined && c.op === "del") continue;
      out.messages.push({ slug: c.slug, index: c.index, op: pair === undefined ? c.op : "rewrite", ...(c.other === undefined ? {} : { other: c.other }) });
      // A split or merge moved words; it added none.
      if (c.op !== "moved" && c.op !== "split" && c.op !== "merged") first(c.m);
    }
  }
  out.bookkeeping = !out.messages.length && !out.added.length && !out.removed.length && !out.renamed.length && !out.reordered.length;
  return out;
}
