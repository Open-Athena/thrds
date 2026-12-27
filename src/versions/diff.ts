/**
 * Alignment and the block, message, thread and snapshot diffs (`thrds.versions`), and `summary`.
 */
import { blockBody, blockKey, blockPlain, elements, elPlain, PROSE_KINDS, tokens, type Block, type Token } from "./blocks.js";
import { SequenceMatcher } from "./difflib.js";
import type { El } from "./inline.js";
import { eq, len, pad2, reprAny, rstrip, split, str, truthy } from "./py.js";

/** The pairing thresholds (`thrds.versions`' constants), as options. */
export interface Thresholds {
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

export const DEFAULTS: Thresholds = { merge: 0.5, containment: 0.7, minContained: 5, pair: 0.2, scores: false };

/** A block removed from one message and added to another, not identical, counts as moved (and edited) at this word
 * ratio (`Differ.crossMoves`): higher than `merge`, since two short lines in different messages often share half
 * their words ("Training ran 900 GPU-h." and "Sweeps ran 61 GPU-h.") without one being the other. */
export const MOVE_SIMILARITY = 0.8;

export interface Message {
  md: string;
  blocks: Block[];
  sender: string | null;
  icon: string | null;
  ids: string[];
}

export interface SnapThread {
  slug: string;
  index: number | null;
  file: string;
  messages: Message[];
  state: unknown;
  target: unknown;
  error: string | null;
}

export interface Snapshot {
  sha: string;
  layout: "threads" | "doc" | "empty";
  threads: SnapThread[];
  emoji: Record<string, string>;
}

const msgKeys = new WeakMap<Message, [string?, string?]>();

export function messageKey(m: Message, ws = false): string {
  let cached = msgKeys.get(m);
  if (!cached) msgKeys.set(m, (cached = []));
  const at = ws ? 1 : 0;
  return (cached[at] ??= JSON.stringify([m.sender, m.blocks.map((b) => blockKey(b, ws))]));
}

export const messagePlain = (m: Message): string => m.blocks.map(blockPlain).join("\n\n");

// --- alignment ---

export interface Pair {
  a: number | null;
  b: number | null;
  moved: boolean;
}

function bisectLeft(xs: number[], v: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Positions in `seq` of one longest increasing subsequence. */
function lis(seq: number[]): Set<number> {
  const tails: number[] = [];
  const tailsAt: number[] = [];
  const prev = Array<number>(seq.length).fill(-1);
  seq.forEach((v, pos) => {
    const k = bisectLeft(tails, v);
    if (k === tails.length) {
      tails.push(v);
      tailsAt.push(pos);
    } else {
      tails[k] = v;
      tailsAt[k] = pos;
    }
    prev[pos] = k > 0 ? tailsAt[k - 1]! : -1;
  });
  const out = new Set<number>();
  let pos = tailsAt.length ? tailsAt[tailsAt.length - 1]! : -1;
  while (pos >= 0) {
    out.add(pos);
    pos = prev[pos]!;
  }
  return out;
}

/** `align(a_keys, b_keys, sim, a_ids, b_ids)`: pair two sequences, in B's order, A-only items after their
 * A-side predecessor. */
export function align(
  aKeys: readonly string[],
  bKeys: readonly string[],
  sim: (i: number, j: number) => number | null,
  aIds?: readonly (readonly string[])[],
  bIds?: readonly (readonly string[])[],
): Pair[] {
  const bOf = new Map<number, number>();
  if (aIds && bIds) {
    const bById = new Map<string, number>();
    const dup = new Set<string>();
    bIds.forEach((ids, j) => {
      for (const x of ids) {
        if (bById.has(x)) dup.add(x);
        bById.set(x, j);
      }
    });
    const used = new Set<number>();
    aIds.forEach((ids, i) => {
      for (const x of ids) {
        const j = bById.get(x);
        if (j !== undefined && !dup.has(x) && !used.has(j)) {
          bOf.set(i, j);
          used.add(j);
          break;
        }
      }
    });
  }
  const ra = aKeys.map((_, i) => i).filter((i) => !bOf.has(i));
  let taken = new Set(bOf.values());
  const rb = bKeys.map((_, j) => j).filter((j) => !taken.has(j));
  const sm = new SequenceMatcher(ra.map((i) => aKeys[i]!), rb.map((j) => bKeys[j]!));
  for (const [tag, i1, i2, j1, j2] of sm.getOpcodes()) {
    if (tag === "equal") {
      for (let k = 0; k < i2 - i1; k++) bOf.set(ra[i1 + k]!, rb[j1 + k]!);
    } else if (tag === "replace") {
      let lo = i1;
      for (let jj = j1; jj < j2; jj++) {
        let best: number | null = null;
        let bestI: number | null = null;
        for (let ii = lo; ii < i2; ii++) {
          const s = sim(ra[ii]!, rb[jj]!);
          if (s !== null && (best === null || s > best)) {
            best = s;
            bestI = ii;
          }
        }
        if (bestI !== null) {
          bOf.set(ra[bestI]!, rb[jj]!);
          lo = bestI + 1;
        }
      }
    }
  }
  taken = new Set(bOf.values());
  const leftA = aKeys.map((_, i) => i).filter((i) => !bOf.has(i));
  for (let j = 0; j < bKeys.length; j++) {
    if (taken.has(j)) continue;
    const at = leftA.findIndex((i) => aKeys[i] === bKeys[j]);
    if (at >= 0) {
      bOf.set(leftA[at]!, j);
      leftA.splice(at, 1);
    }
  }
  const aOf = new Map<number, number>();
  for (const [i, j] of bOf) aOf.set(j, i);
  const inOrder: number[] = [];
  for (let j = 0; j < bKeys.length; j++) if (aOf.has(j)) inOrder.push(aOf.get(j)!);
  const keep = new Set([...lis(inOrder)].map((p) => inOrder[p]!));
  const rows: Pair[] = [];
  for (let j = 0; j < bKeys.length; j++) {
    const i = aOf.has(j) ? aOf.get(j)! : null;
    rows.push({ a: i, b: j, moved: i !== null && !keep.has(i) });
  }
  const unpaired = aKeys.map((_, i) => i).filter((i) => !bOf.has(i));
  for (const i of unpaired) {
    let at = 0;
    rows.forEach((r, k) => {
      if (r.a !== null && r.a < i && !r.moved) at = k + 1;
    });
    rows.splice(at, 0, { a: i, b: null, moved: false });
  }
  return rows;
}

// --- similarity ---

function matchedWords(wa: string[], wb: string[]): number {
  return new SequenceMatcher(wa, wb).matched();
}

function counterAnd(wa: string[], wb: string[]): number {
  const ca = new Map<string, number>();
  for (const w of wa) ca.set(w, (ca.get(w) ?? 0) + 1);
  const cb = new Map<string, number>();
  for (const w of wb) cb.set(w, (cb.get(w) ?? 0) + 1);
  let n = 0;
  for (const [w, c] of ca) n += Math.min(c, cb.get(w) ?? 0);
  return n;
}

export class Differ {
  constructor(readonly t: Thresholds = DEFAULTS) {}

  private pairs(matched: number, la: number, lb: number): boolean {
    const short = Math.min(la, lb);
    return 2 * matched >= this.t.merge * (la + lb) || (short >= this.t.minContained && matched >= this.t.containment * short);
  }

  /** `_similarity(a, b)`: the word ratio when `a` and `b` pair as one edited item, else `null`. */
  similarity(a: string, b: string): number | null {
    const wa = split(a);
    const wb = split(b);
    if (!wa.length && !wb.length) return 1.0;
    if (!this.pairs(counterAnd(wa, wb), wa.length, wb.length)) return null;
    const matched = matchedWords(wa, wb);
    if (!this.pairs(matched, wa.length, wb.length)) return null;
    return (2 * matched) / (wa.length + wb.length);
  }

  // --- blocks ---

  private tableDiff(a: Block | null, b: Block | null, ws: boolean): Record<string, unknown> {
    const aRows = a ? a.rows : [];
    const bRows = b ? b.rows : [];
    const aW = aRows.length ? aRows[0]!.length : 0;
    const bW = bRows.length ? bRows[0]!.length : 0;
    let cols: Pair[];
    if (aRows.length && bRows.length) {
      const ah = aRows[0]!;
      const bh = bRows[0]!;
      cols = align(ah, bh, (i, j) => this.similarity(ah[i]!, bh[j]!));
      if (cols.some((c) => c.a === null || c.b === null) && aW === bW) {
        cols = Array.from({ length: bW }, (_, k) => ({ a: k, b: k, moved: false }));
      }
    } else {
      cols = Array.from({ length: bW }, (_, k): Pair => ({ a: null, b: k, moved: false }));
      if (!cols.length) cols = Array.from({ length: aW }, (_, k): Pair => ({ a: k, b: null, moved: false }));
    }
    const colOps = cols.map((c) => (c.a === null ? "ins" : c.b === null ? "del" : "same"));
    const aligns = cols.map((c) => (c.b !== null && b ? b.aligns[c.b] : a && c.a !== null ? a.aligns[c.a] : null) ?? null);
    const aBody = aRows.slice(1);
    const bBody = bRows.slice(1);
    const rowKey = (r: string[]) => JSON.stringify(r);
    const rowPairs: Pair[] = [
      { a: aRows.length ? 0 : null, b: bRows.length ? 0 : null, moved: false },
      ...align(aBody.map(rowKey), bBody.map(rowKey), (i, j) => this.similarity(aBody[i]!.join(" "), bBody[j]!.join(" "))).map((p) => ({
        a: p.a === null ? null : p.a + 1,
        b: p.b === null ? null : p.b + 1,
        moved: p.moved,
      })),
    ];
    const cellTokens = (md: string) => tokens(elements(md), "", ws);
    const rows: Record<string, unknown>[] = [];
    for (const rp of rowPairs) {
      if (rp.a === null && rp.b === null) continue;
      const cells: Record<string, unknown>[] = [];
      for (const c of cols) {
        const ac = rp.a !== null && c.a !== null ? aRows[rp.a]![c.a]! : null;
        const bc = rp.b !== null && c.b !== null ? bRows[rp.b]![c.b]! : null;
        if (ac === null && bc === null) cells.push({ op: "same", segs: [] });
        else if (ac === null) cells.push({ op: "ins", segs: all("ins", cellTokens(bc!)) });
        else if (bc === null) cells.push({ op: "del", segs: all("del", cellTokens(ac)) });
        else {
          const segs = inlineDiff(cellTokens(ac), cellTokens(bc));
          cells.push({ op: segs.every((s) => s.op === "eq") ? "same" : "edit", segs });
        }
      }
      const op = rp.a === null ? "ins" : rp.b === null ? "del" : cells.every((c) => c.op === "same") ? "same" : "edit";
      rows.push({ op, header: rp.b !== null ? rp.b === 0 : rp.a === 0, moved: rp.moved, cells });
    }
    return { cols: colOps, aligns, rows };
  }

  /** `block_diff(a, b, ws)`. */
  blockDiff(a: Block | null, b: Block | null, ws = false): Record<string, unknown> {
    const blk = (b ?? a)!;
    const op = a === null ? "ins" : b === null ? "del" : blockKey(a, ws) === blockKey(b, ws) ? "same" : "edit";
    const out: Record<string, unknown> = { op, kind: blk.kind };
    if (blk.kind === "item") out.level = a && b && a.level !== b.level ? [a.level, b.level] : blk.level;
    if (PROSE_KINDS.has(blk.kind)) {
      const at = a ? tokens(a.els, a.prefix, ws) : [];
      const bt = b ? tokens(b.els, b.prefix, ws) : [];
      out.segs = a === null ? all("ins", bt) : b === null ? all("del", at) : inlineDiff(at, bt);
      if (this.t.scores && op === "edit") out.sim = wordRatio(blockBody(a!), blockBody(b!));
    } else if (blk.kind === "code") {
      out.lang = blk.lang;
      const al = a ? a.lines : [];
      const bl = b ? b.lines : [];
      const norm = ws ? (s: string) => s : (s: string) => rstrip(s);
      const sm = new SequenceMatcher(al.map(norm), bl.map(norm));
      const lines: Record<string, unknown>[] = [];
      for (const [tag, i1, i2, j1, j2] of sm.getOpcodes()) {
        if (tag === "equal") lines.push(...bl.slice(j1, j2).map((x) => ({ op: "eq", text: x })));
        else {
          lines.push(...al.slice(i1, i2).map((x) => ({ op: "del", text: x })));
          lines.push(...bl.slice(j1, j2).map((x) => ({ op: "ins", text: x })));
        }
      }
      out.lines = lines;
    } else if (blk.kind === "table") {
      out.table = this.tableDiff(a, b, ws);
    } else if (blk.kind === "image") {
      out.a = a ? { url: a.url, alt: a.alt } : null;
      out.b = b ? { url: b.url, alt: b.alt } : null;
    } else {
      out.md = blk.md;
    }
    return out;
  }

  /** `_word_pairs(dels, inss)`: index pairs of a run's removed and added blocks that pair for word highlights. */
  private wordPairs(dels: Block[], inss: Block[]): [number, number, number][] {
    const n = dels.length;
    const m = inss.length;
    const sim = dels.map((d) =>
      inss.map((s) => {
        if (d.kind !== s.kind || !PROSE_KINDS.has(d.kind)) return null;
        const r = wordRatio(blockBody(d), blockBody(s));
        return r >= this.t.pair ? r : null;
      }),
    );
    const best = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(0.0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        const r = sim[i]![j]!;
        best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, r !== null ? best[i + 1]![j + 1]! + r : 0.0);
      }
    }
    const out: [number, number, number][] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      const r = sim[i]![j]!;
      if (r !== null && best[i]![j] === best[i + 1]![j + 1]! + r) {
        out.push([i, j, r]);
        i++;
        j++;
      } else if (best[i]![j] === best[i + 1]![j]) i++;
      else j++;
    }
    return out;
  }

  private attachWords(pairs: Pair[], ab: Block[], bb: Block[], blocks: Record<string, unknown>[], ws: boolean): void {
    let k = 0;
    while (k < pairs.length) {
      let end = k;
      while (end < pairs.length && (pairs[end]!.a === null) !== (pairs[end]!.b === null)) end++;
      if (end === k) {
        k++;
        continue;
      }
      const dels: number[] = [];
      const inss: number[] = [];
      for (let x = k; x < end; x++) (pairs[x]!.b === null ? dels : inss).push(x);
      for (const [i, j, r] of this.wordPairs(dels.map((x) => ab[pairs[x]!.a!]!), inss.map((x) => bb[pairs[x]!.b!]!))) {
        const a = ab[pairs[dels[i]!]!.a!]!;
        const b = bb[pairs[inss[j]!]!.b!]!;
        const words = inlineDiff(tokens(a.els, a.prefix, ws), tokens(b.els, b.prefix, ws));
        blocks[dels[i]!]!.words = blocks[inss[j]!]!.words = words;
        if (this.t.scores) blocks[dels[i]!]!.sim = blocks[inss[j]!]!.sim = r;
      }
      k = end;
    }
  }

  /** `message_diff(a, b, ws)`. */
  messageDiff(a: Message | null, b: Message | null, ws = false): Record<string, unknown> {
    return this.messageParts(a, b, ws).out;
  }

  /** A message diff, and the blocks each of its block diffs is of (`null` on a side it isn't on). */
  private messageParts(a: Message | null, b: Message | null, ws: boolean): { out: Record<string, unknown>; sides: [Block | null, Block | null][] } {
    if (a === null && b === null) throw new Error("message_diff needs at least one side");
    const ab = a ? a.blocks : [];
    const bb = b ? b.blocks : [];
    const pairs = align(
      ab.map((x) => blockKey(x, ws)),
      bb.map((x) => blockKey(x, ws)),
      (i, j) => (ab[i]!.kind === bb[j]!.kind ? this.similarity(blockPlain(ab[i]!), blockPlain(bb[j]!)) : null),
    );
    const sides = pairs.map((p): [Block | null, Block | null] => [p.a !== null ? ab[p.a]! : null, p.b !== null ? bb[p.b]! : null]);
    const blocks = sides.map(([x, y]) => this.blockDiff(x, y, ws));
    this.attachWords(pairs, ab, bb, blocks, ws);
    const op = a === null ? "ins" : b === null ? "del" : messageKey(a, ws) === messageKey(b, ws) ? "same" : "edit";
    const out: Record<string, unknown> = { op, blocks };
    out.sender = a && b && a.sender !== b.sender ? [a.sender, b.sender] : (b ?? a)!.sender;
    const m = (b ?? a)!;
    out.icon = m.icon;
    out.ids = [...m.ids];
    return { out, sides };
  }

  /**
   * Blocks that moved between a thread's messages (a reply split off, two merged, a paragraph moved to another reply):
   * a block removed from one message and added to another (not the one removed and added at its place, a rewrite),
   * neither already paired for word highlights in its own.
   * Each such pair's removed block gets `movedTo` and its added one `movedFrom`, the other message's index (`b ??
   * a`, as the viewer labels it); when the two differ, both get `words`, the added one's diff against the removed one.
   * Identical blocks pair first, then the most similar (`similarity`, at least `MOVE_SIMILARITY`), each block in one
   * pair at most; a rewritten message's blocks only when identical (its own new version is what replaced them).
   */
  private crossMoves(messages: Record<string, unknown>[], sides: [Block | null, Block | null][][], ws: boolean): void {
    type Loose = { k: number; i: number; block: Block; diff: Record<string, unknown> };
    const dels: Loose[] = [];
    const inss: Loose[] = [];
    sides.forEach((ss, k) =>
      ss.forEach(([x, y], i) => {
        const diff = (messages[k]!.blocks as Record<string, unknown>[])[i]!;
        if (diff.words !== undefined) return;
        if (y === null) dels.push({ k, i, block: x!, diff });
        else if (x === null) inss.push({ k, i, block: y, diff });
      }),
    );
    if (!dels.length || !inss.length) return;
    const at = (k: number) => (messages[k]!.b ?? messages[k]!.a) as number;
    const apart = (d: Loose, s: Loose) => d.k !== s.k && at(d.k) !== at(s.k);
    const used = new Set<Loose>();
    const pair = (d: Loose, s: Loose, same: boolean) => {
      used.add(d).add(s);
      d.diff.movedTo = at(s.k);
      s.diff.movedFrom = at(d.k);
      if (!same) d.diff.words = s.diff.words = inlineDiff(tokens(d.block.els, d.block.prefix, ws), tokens(s.block.els, s.block.prefix, ws));
    };
    for (const d of dels) {
      const s = inss.find((s) => !used.has(s) && apart(d, s) && blockKey(s.block, ws) === blockKey(d.block, ws));
      if (s !== undefined) pair(d, s, true);
    }
    const labels = (op: string) => new Set(messages.filter((m) => m.op === op).map((m) => (m.b ?? m.a) as number));
    const removedAt = labels("del");
    const addedAt = labels("ins");
    const rewritten = (x: Loose) => removedAt.has(at(x.k)) && addedAt.has(at(x.k));
    const similar: [number, Loose, Loose][] = [];
    for (const d of dels) {
      if (used.has(d) || rewritten(d) || !PROSE_KINDS.has(d.block.kind)) continue;
      for (const s of inss) {
        if (used.has(s) || rewritten(s) || !apart(d, s) || s.block.kind !== d.block.kind) continue;
        const r = this.similarity(blockPlain(d.block), blockPlain(s.block));
        if (r !== null && r >= MOVE_SIMILARITY) similar.push([r, d, s]);
      }
    }
    similar.sort((x, y) => y[0] - x[0]);
    for (const [, d, s] of similar) if (!used.has(d) && !used.has(s)) pair(d, s, false);
  }

  /** `thread_diff(a, b, ws)`. */
  threadDiff(a: SnapThread | null, b: SnapThread | null, ws = false): Record<string, unknown> {
    const am = a ? a.messages : [];
    const bm = b ? b.messages : [];
    const pairs = align(
      am.map((m) => messageKey(m, ws)),
      bm.map((m) => messageKey(m, ws)),
      (i, j) => this.similarity(messagePlain(am[i]!), messagePlain(bm[j]!)),
      am.map((m) => m.ids),
      bm.map((m) => m.ids),
    );
    const parts = pairs.map((p) => this.messageParts(p.a !== null ? am[p.a]! : null, p.b !== null ? bm[p.b]! : null, ws));
    const messages = pairs.map((p, k): Record<string, unknown> => ({ ...parts[k]!.out, a: p.a, b: p.b, moved: p.moved }));
    this.crossMoves(messages, parts.map((x) => x.sides), ws);
    const events: Record<string, unknown>[] = [];
    if (a && b) {
      if (a.slug !== b.slug) events.push({ type: "rename", from: a.slug, to: b.slug });
      if (a.index !== b.index && a.index !== null && b.index !== null) events.push({ type: "renumber", from: a.index, to: b.index });
      for (const k of ["state", "target"] as const) if (!eq(a[k], b[k])) events.push({ type: k, from: a[k], to: b[k] });
    }
    const op =
      a === null ? "ins" : b === null ? "del" : messages.every((m) => m.op === "same" && !m.moved) ? "same" : "edit";
    const t = (b ?? a)!;
    const out: Record<string, unknown> = {
      slug: t.slug,
      op,
      events,
      messages,
      before: sides(a),
      after: sides(b),
    };
    if (t.error !== null) out.error = t.error;
    return out;
  }

  /** `diff(a, b, renamed, ws)`: snapshot `a` → `b`. */
  diff(a: Snapshot, b: Snapshot, renamed: Record<string, string> = {}, ws = false): Diff {
    const aSlugs = a.threads.map((t) => t.slug);
    const bSlugs = b.threads.map((t) => t.slug);
    const pairs = align(
      aSlugs,
      bSlugs,
      () => 0.0,
      aSlugs.map((s) => [`slug:${Object.hasOwn(renamed, s) ? renamed[s] : s}`]),
      bSlugs.map((s) => [`slug:${s}`]),
    );
    const threads = pairs.map((p) => this.threadDiff(p.a !== null ? a.threads[p.a]! : null, p.b !== null ? b.threads[p.b]! : null, ws));
    const emoji: Record<string, { sha: string; file: string }> = {};
    for (const [n, f] of Object.entries(a.emoji)) emoji[n] = { sha: a.sha, file: f };
    for (const [n, f] of Object.entries(b.emoji)) emoji[n] = { sha: b.sha, file: f };
    const out: Diff = { a: a.sha, b: b.sha, threads, emoji, summary: "" };
    if (a.layout !== b.layout && a.layout !== "empty") out.layout = [a.layout, b.layout];
    out.summary = summary(out);
    return out;
  }
}

export interface Diff {
  a: string;
  b: string;
  threads: Record<string, unknown>[];
  emoji: Record<string, { sha: string; file: string }>;
  layout?: [string, string];
  summary: string;
}

const sides = (t: SnapThread | null): Record<string, unknown> =>
  t === null ? {} : { index: t.index, file: t.file, state: t.state, target: t.target };

/** `difflib`'s ratio over the words of `a` and `b`. */
export function wordRatio(a: string, b: string): number {
  const wa = split(a);
  const wb = split(b);
  if (!wa.length || !wb.length) return 0.0;
  return (2 * matchedWords(wa, wb)) / (wa.length + wb.length);
}

// --- inline (word) diffs ---

type Seg = Record<string, unknown> & { op: string };

/** Adjacent text segments with the same op, style and prefix-ness joined. */
function merge(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  for (const s of segs) {
    const p = out[out.length - 1];
    if (p && s.type === "text" && p.type === "text" && s.op === p.op && eq(s.style, p.style) && eq(s.prefix, p.prefix)) {
      out[out.length - 1] = { ...p, text: (p.text as string) + (s.text as string) };
    } else out.push(s);
  }
  return out;
}

const all = (op: string, toks: Token[]): Seg[] => merge(toks.map(([el]) => ({ op, ...el })));

/** A text token's word, without the spaces after it (`null`: not text, or a list marker). */
function word([el]: Token): string | null {
  if (el.type !== "text" || el.prefix) return null;
  const w = rstrip(el.text as string, " \t");
  return w === "" ? null : w;
}

/** Tokens that differ only in the spaces after them: the same word, ending its line on one side only ("year" →
 *  "year so far"). Their match keys differ, so the matcher replaces one with the other. */
const sameWord = (x: Token, y: Token): boolean => word(x) !== null && word(x) === word(y) && eq(x[0].style ?? null, y[0].style ?? null);

/** Such a pair as the word, kept, and its spaces, changed. */
function wordKept(x: Token, y: Token): Seg[] {
  const w = word(y)!;
  const [xs, ys] = [(x[0].text as string).slice(w.length), (y[0].text as string).slice(w.length)];
  return [{ op: "eq", ...y[0], text: w }, ...(xs ? [{ op: "del", ...x[0], text: xs }] : []), ...(ys ? [{ op: "ins", ...y[0], text: ys }] : [])];
}

/** `inline_diff(a, b)`: segments turning token list `a` into `b`. An equal run of three characters or fewer between
 * two changes joins them. A changed run's first or last word that only gained or lost the spaces after it is kept, its
 * spaces marked (`sameWord`), so a clause added at a line's end shows as the clause alone. */
export function inlineDiff(a: Token[], b: Token[]): Seg[] {
  const sm = new SequenceMatcher(
    a.map(([, k]) => k),
    b.map(([, k]) => k),
  );
  const ops = sm.getOpcodes();
  const merged: [string, number, number, number, number][] = [];
  ops.forEach(([tag, i1, i2, j1, j2], k) => {
    const short = tag === "equal" && b.slice(j1, j2).reduce((n, [el]) => n + len(elPlain(el as El)), 0) <= 3;
    const last = merged[merged.length - 1];
    if (short && k > 0 && k < ops.length - 1 && last && last[0] !== "equal") {
      merged[merged.length - 1] = ["replace", last[1], i2, last[3], j2];
      return;
    }
    if (last && last[0] !== "equal" && tag !== "equal") {
      merged[merged.length - 1] = ["replace", last[1], i2, last[3], j2];
      return;
    }
    merged.push([tag, i1, i2, j1, j2]);
  });
  const segs: Seg[] = [];
  for (const [tag, i1, i2, j1, j2] of merged) {
    if (tag === "equal") segs.push(...b.slice(j1, j2).map(([el]) => ({ op: "eq", ...el })));
    else {
      let [p, q, r, t] = [i1, i2, j1, j2];
      const head: Seg[] = [];
      const tail: Seg[] = [];
      for (; p < q && r < t && sameWord(a[p]!, b[r]!); p++, r++) head.push(...wordKept(a[p]!, b[r]!));
      for (; p < q && r < t && sameWord(a[q - 1]!, b[t - 1]!); q--, t--) tail.unshift(...wordKept(a[q - 1]!, b[t - 1]!));
      segs.push(...head);
      segs.push(...a.slice(p, q).map(([el]) => ({ op: "del", ...el })));
      segs.push(...b.slice(r, t).map(([el]) => ({ op: "ins", ...el })));
      segs.push(...tail);
    }
  }
  return merge(segs);
}

// --- summary ---

const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;
const orDash = (v: unknown): string => (truthy(v) ? str(v) : "–");

/** `summary(d)`: one line for a diff. */
export function summary(d: Pick<Diff, "threads" | "layout">): string {
  const parts: string[] = [];
  if (eq(d.layout, ["doc", "threads"])) parts.push("split into per-thread files");
  const threads = d.threads as Record<string, any>[];
  if (threads.length && threads.every((t) => t.op === "ins")) {
    return `${count(threads.length, "thread")}: ${threads.map((t) => t.slug).join(", ")}`;
  }
  const both = threads.filter((t) => t.op !== "ins" && t.op !== "del");
  const eventKeys = (t: Record<string, any>) =>
    new Set((t.events as Record<string, unknown>[]).filter((e) => e.type === "state" || e.type === "target").map((e) => JSON.stringify([e.type, e.from, e.to])));
  let shared = new Set<string>();
  if (both.length > 1) {
    shared = eventKeys(both[0]!);
    for (const t of both.slice(1)) {
      const ks = eventKeys(t);
      shared = new Set([...shared].filter((k) => ks.has(k)));
    }
  }
  const tupleStr = (k: string) => {
    const [kind, frm, to] = JSON.parse(k) as unknown[];
    return `(${reprAny(kind)}, ${reprAny(frm)}, ${reprAny(to)})`;
  };
  const sortedShared = [...shared].sort((x, y) => {
    const [a, b] = [tupleStr(x), tupleStr(y)];
    return a < b ? -1 : a > b ? 1 : 0;
  });
  for (const k of sortedShared) {
    const [kind, frm, to] = JSON.parse(k) as unknown[];
    parts.push(`all threads: ${str(kind)} ${orDash(frm)} → ${orDash(to)}`);
  }
  for (const t of threads) {
    if (t.op === "ins") {
      parts.push(`+${t.slug} (${count(t.messages.length, "message")})`);
      continue;
    }
    if (t.op === "del") {
      parts.push(`-${t.slug}`);
      continue;
    }
    let label: string = t.slug;
    const bits: string[] = [];
    for (const e of t.events as Record<string, any>[]) {
      if (e.type === "rename") label = `${e.from} → ${e.to}`;
      else if (e.type === "renumber") bits.push(`moved ${pad2(e.from)} → ${pad2(e.to)}`);
      else if (!shared.has(JSON.stringify([e.type, e.from, e.to]))) bits.push(`${e.type} ${orDash(e.from)} → ${orDash(e.to)}`);
    }
    const ms = t.messages as Record<string, any>[];
    const edited = ms.filter((m) => m.op === "edit").length;
    const added = ms.filter((m) => m.op === "ins").length;
    const removed = ms.filter((m) => m.op === "del").length;
    const moved = ms.filter((m) => m.moved).length;
    if (edited) bits.push(`${count(edited, "message")} edited`);
    if (added) bits.push(`+${count(added, "message")}`);
    if (removed) bits.push(`-${count(removed, "message")}`);
    if (moved) bits.push(`${count(moved, "message")} moved`);
    if (bits.length) parts.push(`${label}: ${bits.join(", ")}`);
    else if (label !== t.slug) parts.push(label);
  }
  return parts.join(" · ") || "no content changes";
}
