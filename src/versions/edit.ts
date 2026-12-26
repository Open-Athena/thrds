/**
 * Edits to one thread file's text (`NN-slug.md`), as the version viewer makes them (`specs/done/viewer-editing.md`, Phase 2):
 * set a message's body, split one at a point, join one with the next, add a reply, delete one, or move one. Each
 * changes only the messages it names: the frontmatter, every other message, and the blank lines around them stay as
 * written. A boundary an edit makes is written as `serializeThread` writes one: a blank line, `+++`, a blank line.
 *
 * Identity travels with a message: a reply posted `as` a sender profile keeps its `+++ as <name>` wherever it moves,
 * and a split's second half is from the same sender as its first. The OP's sender is the frontmatter's `op_sender`, so
 * a message can become the OP (by a move, or by deleting the OP) only if it has that sender too. Others' replies
 * (`+++ @author`) aren't ours to change: no edit touches one, or moves past one.
 *
 * Reactions (`<!-- reactions: … -->`, a message's last line) stay with the message at that position, whose Slack
 * message keeps them: a split leaves them on its first half, and a join keeps the first message's and drops the
 * second's.
 */
import { leadingFrontmatter, REPLY_DELIM_RE, REPLY_RE } from "./md.js";
import { strip } from "./py.js";
import { isReactionsLine } from "./reactions.js";

export type EditOp =
  /** Replace message `index`'s body. */
  | { op: "set"; index: number; body: string }
  /** Message `index` becomes `body` up to `at`, and the rest of `body` a new message after it. */
  | { op: "split"; index: number; body: string; at: number }
  /** Message `index` and the next become one. */
  | { op: "join"; index: number }
  /** A new reply after message `index`, from the session's default sender. */
  | { op: "insert"; index: number; body: string }
  | { op: "delete"; index: number }
  /** Swap message `index` with the one before (`by: -1`) or after (`by: 1`). */
  | { op: "move"; index: number; by: -1 | 1 };

/** An edit this file doesn't allow (an empty message, someone else's reply, a sender that can't be the OP's). */
export class EditError extends Error {}

/** What can be done to one message (`editOps`). */
export interface MessageOps {
  /** Set its body, or split it. */
  edit: boolean;
  /** Join it with the next. */
  join: boolean;
  delete: boolean;
  up: boolean;
  down: boolean;
}

interface Part {
  /** The `+++` line that opens it, as written; `null` for the OP. */
  delim: string | null;
  lines: string[];
}

interface Cut {
  /** The frontmatter's lines, if any. */
  head: string[];
  parts: Part[];
  opSender: string | null;
}

function cut(text: string): Cut {
  const lines = text.split("\n");
  const [fm, start] = leadingFrontmatter(lines);
  const parts: Part[] = [{ delim: null, lines: [] }];
  for (const line of lines.slice(start)) {
    if (REPLY_DELIM_RE.test(line)) parts.push({ delim: line, lines: [] });
    else parts[parts.length - 1]!.lines.push(line);
  }
  return { head: lines.slice(0, start), parts, opSender: fm.op_sender };
}

const join = (c: Cut): string => [...c.head, ...c.parts.flatMap((p) => (p.delim === null ? p.lines : [p.delim, ...p.lines]))].join("\n");

const blank = (line: string): boolean => strip(line) === "";

/** A part's lines as `[lead, core, trail]`: blank lines before its text, its text, blank lines after. */
function spans(p: Part): [string[], string[], string[]] {
  let s = 0;
  while (s < p.lines.length && blank(p.lines[s]!)) s++;
  let e = p.lines.length;
  while (e > s && blank(p.lines[e - 1]!)) e--;
  return [p.lines.slice(0, s), p.lines.slice(s, e), p.lines.slice(e)];
}

/** A message's body, as `parseThread` reads it. */
const bodyOf = (p: Part): string => strip(p.lines.join("\n"));

/** `body`'s lines, or an `EditError` if it's empty. */
function bodyLines(body: string, what: string): string[] {
  const b = strip(body);
  if (!b) throw new EditError(`${what} would be empty`);
  return b.split("\n");
}

/** `lines` without a trailing reactions line, and that line (or `null`). */
function popReactions(lines: string[]): [string[], string | null] {
  const last = lines[lines.length - 1];
  if (last === undefined || !isReactionsLine(last)) return [lines, null];
  let end = lines.length - 1;
  while (end > 0 && blank(lines[end - 1]!)) end--;
  return [lines.slice(0, end), last];
}

/** `(author, sender)` from a `+++` line. */
function who(delim: string): [string | null, string | null] {
  const m = REPLY_RE.exec(delim);
  if (m === null) throw new EditError(`malformed reply delimiter ${JSON.stringify(delim)}`);
  return [m[1] ?? null, m[2] ?? null];
}

const foreign = (p: Part): boolean => p.delim !== null && who(p.delim)[0] !== null;

/** The `+++` line for a reply from the OP's sender. */
const opDelim = (c: Cut): string => (c.opSender === null ? "+++" : `+++ as ${c.opSender}`);

/** Whether `p` (a reply) can become the OP: it's from the OP's sender. */
function canLead(c: Cut, p: Part): boolean {
  if (p.delim === null) return true;
  const [author, sender] = who(p.delim);
  return author === null && sender === c.opSender;
}

function at(c: Cut, i: number): Part {
  const p = c.parts[i];
  if (p === undefined) throw new EditError(`no message [${i}]`);
  return p;
}

function own(p: Part, i: number): Part {
  if (foreign(p)) throw new EditError(`[${i}] is ${who(p.delim!)[0]}'s reply, not yours to change`);
  return p;
}

/** A part with `core` for its text, keeping `p`'s blank lines (or `trail` for after it). */
function withCore(p: Part, core: string[], trail?: string[]): Part {
  const [lead, , after] = spans(p);
  return { delim: p.delim, lines: [...lead, ...core, ...(trail ?? after)] };
}

/** `c` with a new part holding `core` after part `i`, opened by `delim`: it takes over `i`'s trailing lines (the file's
 * last newline, or the blank line before the next `+++`), and `i` ends with one blank line. */
function insertAfter(c: Cut, i: number, delim: string, core: string[]): void {
  const p = c.parts[i]!;
  const [, pCore, trail] = spans(p);
  c.parts.splice(i, 1, withCore(p, pCore, [""]), { delim, lines: ["", ...core, ...trail] });
}

/** Swap parts `i` and `j` (`i < j`): their texts and senders trade places, each place keeps its blank lines. */
function swap(c: Cut, i: number, j: number): void {
  const [p, q] = [c.parts[i]!, c.parts[j]!];
  if (i === 0 && !canLead(c, q)) throw new EditError(`[${j}] can't be the OP: the OP is from ${c.opSender ?? "your default sender"}`);
  const [, pCore] = spans(p);
  const [, qCore] = spans(q);
  c.parts[i] = { ...withCore(p, qCore), delim: i === 0 ? null : q.delim };
  c.parts[j] = { ...withCore(q, pCore), delim: i === 0 ? opDelim(c) : p.delim };
}

/** `text` with `e` applied. Throws `EditError` for an edit the file doesn't allow. */
export function applyEdit(text: string, e: EditOp): string {
  const c = cut(text);
  const i = e.index;
  const p = at(c, i);
  switch (e.op) {
    case "set":
      c.parts[i] = withCore(own(p, i), bodyLines(e.body, `[${i}]`));
      break;
    case "split": {
      own(p, i);
      const head = bodyLines(e.body.slice(0, e.at), "the part before the cursor");
      const [rest, reactions] = popReactions(strip(e.body.slice(e.at)).split("\n"));
      if (!strip(rest.join("\n"))) throw new EditError("the part after the cursor would be empty");
      c.parts[i] = withCore(p, reactions === null ? head : [...head, "", reactions]);
      insertAfter(c, i, i === 0 ? opDelim(c) : p.delim!, rest);
      break;
    }
    case "join": {
      const q = own(at(c, i + 1), i + 1);
      own(p, i);
      const [pCore, reactions] = popReactions(spans(p)[1]);
      const [qCore] = popReactions(spans(q)[1]);
      c.parts.splice(i, 2, withCore(p, [...pCore, "", ...qCore, ...(reactions === null ? [] : ["", reactions])], spans(q)[2]));
      break;
    }
    case "insert":
      insertAfter(c, i, "+++", bodyLines(e.body, "a new reply"));
      break;
    case "delete":
      own(p, i);
      if (c.parts.length === 1) throw new EditError("a thread's only message can't be deleted");
      if (i === 0) {
        const q = c.parts[1]!;
        if (!canLead(c, q)) throw new EditError(`deleting the OP makes [1] the OP, but it's from another sender`);
        c.parts.splice(0, 2, { delim: null, lines: [...spans(p)[0], ...spans(q)[1], ...spans(q)[2]] });
      } else {
        // The message before keeps its spacing, unless it's now the last: then it ends as the file did.
        const prev = c.parts[i - 1]!;
        c.parts.splice(i - 1, 2, i === c.parts.length - 1 ? withCore(prev, spans(prev)[1], spans(p)[2]) : prev);
      }
      break;
    case "move": {
      const j = i + e.by;
      own(p, i);
      own(at(c, j), j);
      swap(c, Math.min(i, j), Math.max(i, j));
      break;
    }
  }
  return join(c);
}

/** Each message's body, as the editor starts from it (what `parseThread` reads). */
export const messageBodies = (text: string): string[] => cut(text).parts.map(bodyOf);

/** What can be done to each message of `text`. */
export function editOps(text: string): MessageOps[] {
  const c = cut(text);
  const n = c.parts.length;
  const mine = c.parts.map((p) => !foreign(p));
  const lead = c.parts.map((p) => canLead(c, p));
  return c.parts.map((_, i) => ({
    edit: mine[i]!,
    join: i + 1 < n && mine[i]! && mine[i + 1]!,
    delete: mine[i]! && n > 1 && (i > 0 || lead[1]!),
    up: i > 0 && mine[i]! && mine[i - 1]! && (i > 1 || lead[i]!),
    down: i + 1 < n && mine[i]! && mine[i + 1]! && (i > 0 || lead[1]!),
  }));
}
