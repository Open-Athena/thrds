/**
 * `git diff -M` between two flat trees, as text: per-file unified diffs with git's headers, for the viewer's `lines`
 * view (`thrds.versions.Session.lines`).
 *
 * Hunks come from a port of git's xdiff (`xdiffi.c`, `xemit.c`): the Myers middle-snake split after discarding lines
 * the other file lacks, change groups slid with the indent heuristic, 3 lines of context, and the default function
 * line (the last line starting with a letter, `_` or `$`) in each hunk header. Not ported: xdiff's cost cut-offs for
 * diffs over 256 edits (the result is then minimal, where git's is approximate), and abbreviations longer than 7.
 */
import { byName, detectRenames, isBinary } from "./renames.js";

const { max, min } = Math;

const CONTEXT = 3;
const MAX_INDENT = 200;
const MAX_BLANKS = 20;
const LINE_MAX = Number.MAX_SAFE_INTEGER;
const SIMSCAN_WINDOW = 100;
const KPDIS_RUN = 4;
const MAX_EQLIMIT = 1024;
const INDENT_HEURISTIC_MAX_SLIDING = 100;

/** A file's records: lines with their newlines, the last without one if the file doesn't end in one. */
export const records = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

interface XFile {
  recs: string[];
  /** Equivalence class per record. */
  ha: number[];
  n: number;
  /** `rchg[i]` (changed) at `ch[i + 1]`, with sentinels at `-1` and `n`. */
  ch: Uint8Array;
}

const bogosqrt = (n: number): number => {
  let i = 1;
  for (; n > 0; n >>= 2) i <<= 1;
  return i;
};

/** `xdl_clean_mmatch`: whether a line with many matches sits in a run of lines without, and so is discarded. */
function cleanMmatch(dis: Uint8Array, i: number, s: number, e: number): boolean {
  if (i - s > SIMSCAN_WINDOW) s = i - SIMSCAN_WINDOW;
  if (e - i > SIMSCAN_WINDOW) e = i + SIMSCAN_WINDOW;
  let rdis0 = 0;
  let rpdis0 = 1;
  for (let r = 1; i - r >= s; r++) {
    if (!dis[i - r]) rdis0++;
    else if (dis[i - r] === 2) rpdis0++;
    else break;
  }
  if (rdis0 === 0) return false;
  let rdis1 = 0;
  let rpdis1 = 1;
  for (let r = 1; i + r <= e; r++) {
    if (!dis[i + r]) rdis1++;
    else if (dis[i + r] === 2) rpdis1++;
    else break;
  }
  if (rdis1 === 0) return false;
  rdis1 += rdis0;
  rpdis1 += rpdis0;
  return rpdis1 * KPDIS_RUN < rpdis1 + rdis1;
}

/** `xdl_split`: the middle snake of `ha1[off1:lim1]` × `ha2[off2:lim2]`. */
function split(
  ha1: number[],
  off1: number,
  lim1: number,
  ha2: number[],
  off2: number,
  lim2: number,
  kvdf: Float64Array,
  kvdb: Float64Array,
  o: number,
): [number, number] {
  const dmin = off1 - lim2;
  const dmax = lim1 - off2;
  const fmid = off1 - off2;
  const bmid = lim1 - lim2;
  const odd = (fmid - bmid) & 1;
  let fmin = fmid;
  let fmax = fmid;
  let bmin = bmid;
  let bmax = bmid;
  kvdf[fmid + o] = off1;
  kvdb[bmid + o] = lim1;
  for (;;) {
    if (fmin > dmin) kvdf[--fmin - 1 + o] = -1;
    else ++fmin;
    if (fmax < dmax) kvdf[++fmax + 1 + o] = -1;
    else --fmax;
    for (let d = fmax; d >= fmin; d -= 2) {
      let i1 = kvdf[d - 1 + o]! >= kvdf[d + 1 + o]! ? kvdf[d - 1 + o]! + 1 : kvdf[d + 1 + o]!;
      let i2 = i1 - d;
      while (i1 < lim1 && i2 < lim2 && ha1[i1] === ha2[i2]) {
        i1++;
        i2++;
      }
      kvdf[d + o] = i1;
      if (odd && bmin <= d && d <= bmax && kvdb[d + o]! <= i1) return [i1, i2];
    }
    if (bmin > dmin) kvdb[--bmin - 1 + o] = LINE_MAX;
    else ++bmin;
    if (bmax < dmax) kvdb[++bmax + 1 + o] = LINE_MAX;
    else --bmax;
    for (let d = bmax; d >= bmin; d -= 2) {
      let i1 = kvdb[d - 1 + o]! < kvdb[d + 1 + o]! ? kvdb[d - 1 + o]! : kvdb[d + 1 + o]! - 1;
      let i2 = i1 - d;
      while (i1 > off1 && i2 > off2 && ha1[i1 - 1] === ha2[i2 - 1]) {
        i1--;
        i2--;
      }
      kvdb[d + o] = i1;
      if (!odd && fmin <= d && d <= fmax && i1 <= kvdf[d + o]!) return [i1, i2];
    }
  }
}

/** `xdl_do_diff`: mark each file's changed records. */
function diff(f1: XFile, f2: XFile): void {
  const n1 = f1.n;
  const n2 = f2.n;
  const len1 = new Map<number, number>();
  const len2 = new Map<number, number>();
  for (const h of f1.ha) len1.set(h, (len1.get(h) ?? 0) + 1);
  for (const h of f2.ha) len2.set(h, (len2.get(h) ?? 0) + 1);
  const lim = min(n1, n2);
  let start = 0;
  while (start < lim && f1.ha[start] === f2.ha[start]) start++;
  let tail = 0;
  while (tail < lim - start && f1.ha[n1 - 1 - tail] === f2.ha[n2 - 1 - tail]) tail++;
  const reduce = (f: XFile, other: Map<number, number>): [number[], number[]] => {
    const end = f.n - tail - 1;
    const mlim = min(bogosqrt(f.n), MAX_EQLIMIT);
    const dis = new Uint8Array(f.n + 1);
    for (let i = start; i <= end; i++) {
      const nm = other.get(f.ha[i]!) ?? 0;
      dis[i] = nm === 0 ? 0 : nm >= mlim ? 2 : 1;
    }
    const rindex: number[] = [];
    const ha: number[] = [];
    for (let i = start; i <= end; i++) {
      if (dis[i] === 1 || (dis[i] === 2 && !cleanMmatch(dis, i, start, end))) {
        rindex.push(i);
        ha.push(f.ha[i]!);
      } else f.ch[i + 1] = 1;
    }
    return [rindex, ha];
  };
  const [r1, ha1] = reduce(f1, len2);
  const [r2, ha2] = reduce(f2, len1);
  const size = ha1.length + ha2.length + 3;
  const kvdf = new Float64Array(size);
  const kvdb = new Float64Array(size);
  const o = ha2.length + 1;
  const stack: [number, number, number, number][] = [[0, ha1.length, 0, ha2.length]];
  while (stack.length) {
    let [off1, lim1, off2, lim2] = stack.pop()!;
    while (off1 < lim1 && off2 < lim2 && ha1[off1] === ha2[off2]) {
      off1++;
      off2++;
    }
    while (off1 < lim1 && off2 < lim2 && ha1[lim1 - 1] === ha2[lim2 - 1]) {
      lim1--;
      lim2--;
    }
    if (off1 === lim1) for (; off2 < lim2; off2++) f2.ch[r2[off2]! + 1] = 1;
    else if (off2 === lim2) for (; off1 < lim1; off1++) f1.ch[r1[off1]! + 1] = 1;
    else {
      const [i1, i2] = split(ha1, off1, lim1, ha2, off2, lim2, kvdf, kvdb, o);
      stack.push([i1, lim1, i2, lim2], [off1, i1, off2, i2]);
    }
  }
}

// --- compaction (`xdl_change_compact`) ---

interface Group {
  start: number;
  end: number;
}

const changed = (f: XFile, i: number): boolean => f.ch[i + 1] === 1;

function groupInit(f: XFile): Group {
  const g = { start: 0, end: 0 };
  while (changed(f, g.end)) g.end++;
  return g;
}

function groupNext(f: XFile, g: Group): boolean {
  if (g.end === f.n) return false;
  g.start = g.end + 1;
  for (g.end = g.start; changed(f, g.end); g.end++);
  return true;
}

function groupPrevious(f: XFile, g: Group): boolean {
  if (g.start === 0) return false;
  g.end = g.start - 1;
  for (g.start = g.end; changed(f, g.start - 1); g.start--);
  return true;
}

function slideDown(f: XFile, g: Group): boolean {
  if (g.end < f.n && f.ha[g.start] === f.ha[g.end]) {
    f.ch[g.start++ + 1] = 0;
    f.ch[g.end++ + 1] = 1;
    while (changed(f, g.end)) g.end++;
    return true;
  }
  return false;
}

function slideUp(f: XFile, g: Group): boolean {
  if (g.start > 0 && f.ha[g.start - 1] === f.ha[g.end - 1]) {
    f.ch[--g.start + 1] = 1;
    f.ch[--g.end + 1] = 0;
    while (changed(f, g.start - 1)) g.start--;
    return true;
  }
  return false;
}

function getIndent(rec: string): number {
  let ret = 0;
  for (const c of rec) {
    if (!" \t\n\v\f\r".includes(c)) return ret;
    if (c === " ") ret += 1;
    else if (c === "\t") ret += 8 - (ret % 8);
    if (ret >= MAX_INDENT) return MAX_INDENT;
  }
  return -1;
}

interface Split {
  endOfFile: boolean;
  indent: number;
  preBlank: number;
  preIndent: number;
  postBlank: number;
  postIndent: number;
}

function measureSplit(f: XFile, at: number): Split {
  const m: Split = { endOfFile: at >= f.n, indent: at >= f.n ? -1 : getIndent(f.recs[at]!), preBlank: 0, preIndent: -1, postBlank: 0, postIndent: -1 };
  for (let i = at - 1; i >= 0; i--) {
    m.preIndent = getIndent(f.recs[i]!);
    if (m.preIndent !== -1) break;
    if (++m.preBlank === MAX_BLANKS) {
      m.preIndent = 0;
      break;
    }
  }
  for (let i = at + 1; i < f.n; i++) {
    m.postIndent = getIndent(f.recs[i]!);
    if (m.postIndent !== -1) break;
    if (++m.postBlank === MAX_BLANKS) {
      m.postIndent = 0;
      break;
    }
  }
  return m;
}

interface Score {
  effectiveIndent: number;
  penalty: number;
}

function scoreAddSplit(m: Split, s: Score): void {
  if (m.preIndent === -1 && m.preBlank === 0) s.penalty += 1;
  if (m.endOfFile) s.penalty += 21;
  const postBlank = m.indent === -1 ? 1 + m.postBlank : 0;
  const totalBlank = m.preBlank + postBlank;
  s.penalty += -30 * totalBlank;
  s.penalty += 6 * postBlank;
  const indent = m.indent !== -1 ? m.indent : m.postIndent;
  const anyBlanks = totalBlank !== 0;
  s.effectiveIndent += indent;
  if (indent === -1 || m.preIndent === -1 || indent === m.preIndent) return;
  if (indent > m.preIndent) s.penalty += anyBlanks ? 10 : -4;
  else if (m.postIndent !== -1 && m.postIndent > indent) s.penalty += anyBlanks ? 17 : 24;
  else s.penalty += anyBlanks ? 17 : 23;
}

const scoreCmp = (a: Score, b: Score): number =>
  60 * (Number(a.effectiveIndent > b.effectiveIndent) - Number(a.effectiveIndent < b.effectiveIndent)) + (a.penalty - b.penalty);

function bug(what: string): never {
  throw new Error(`xdiff: ${what}`);
}

function compact(f: XFile, o: XFile): void {
  const g = groupInit(f);
  const go = groupInit(o);
  for (;;) {
    if (g.end !== g.start) {
      let groupsize: number;
      let endMatchingOther: number;
      let earliestEnd: number;
      do {
        groupsize = g.end - g.start;
        endMatchingOther = -1;
        while (slideUp(f, g)) if (!groupPrevious(o, go)) bug("group sync broken sliding up");
        earliestEnd = g.end;
        if (go.end > go.start) endMatchingOther = g.end;
        for (;;) {
          if (!slideDown(f, g)) break;
          if (!groupNext(o, go)) bug("group sync broken sliding down");
          if (go.end > go.start) endMatchingOther = g.end;
        }
      } while (groupsize !== g.end - g.start);
      if (g.end === earliestEnd) {
        // can't slide
      } else if (endMatchingOther !== -1) {
        while (go.end === go.start) {
          if (!slideUp(f, g)) bug("match disappeared");
          if (!groupPrevious(o, go)) bug("group sync broken sliding to match");
        }
      } else {
        let shift = max(earliestEnd, g.end - groupsize - 1, g.end - INDENT_HEURISTIC_MAX_SLIDING);
        let best = -1;
        let bestScore: Score = { effectiveIndent: 0, penalty: 0 };
        for (; shift <= g.end; shift++) {
          const score = { effectiveIndent: 0, penalty: 0 };
          scoreAddSplit(measureSplit(f, shift), score);
          scoreAddSplit(measureSplit(f, shift - groupsize), score);
          if (best === -1 || scoreCmp(score, bestScore) <= 0) {
            bestScore = score;
            best = shift;
          }
        }
        while (g.end > best) {
          if (!slideUp(f, g)) bug("best shift unreached");
          if (!groupPrevious(o, go)) bug("group sync broken sliding to blank line");
        }
      }
    }
    if (!groupNext(f, g)) break;
    if (!groupNext(o, go)) bug("group sync broken moving to next group");
  }
}

// --- hunks (`xemit.c`) ---

interface Change {
  i1: number;
  i2: number;
  chg1: number;
  chg2: number;
}

function script(f1: XFile, f2: XFile): Change[] {
  const out: Change[] = [];
  for (let i1 = f1.n, i2 = f2.n; i1 >= 0 || i2 >= 0; i1--, i2--) {
    if (f1.ch[i1] || f2.ch[i2]) {
      const l1 = i1;
      const l2 = i2;
      while (f1.ch[i1]) i1--;
      while (f2.ch[i2]) i2--;
      out.unshift({ i1, i2, chg1: l1 - i1, chg2: l2 - i2 });
    }
  }
  return out;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/** `def_ff`: a line starting with a letter, `_` or `$`, cut to 80 bytes, without trailing whitespace. */
function funcName(rec: string): string | null {
  if (!/^[A-Za-z_$]/.test(rec)) return null;
  let bytes = enc.encode(rec);
  if (bytes.length > 80) bytes = bytes.subarray(0, 80);
  let len = bytes.length;
  while (len > 0 && [0x20, 0x09, 0x0a, 0x0b, 0x0c, 0x0d].includes(bytes[len - 1]!)) len--;
  return dec.decode(bytes.subarray(0, len));
}

const emit = (prefix: string, rec: string): string => prefix + rec + (rec.endsWith("\n") ? "" : "\n\\ No newline at end of file\n");

const range = (s: number, c: number): string => `${c ? s : s - 1}${c === 1 ? "" : `,${c}`}`;

/** The hunks of `a` → `b` (file texts), as `git diff` prints them. */
export function hunks(a: string, b: string): string {
  const f1: XFile = { recs: records(a), ha: [], n: 0, ch: new Uint8Array(0) };
  const f2: XFile = { recs: records(b), ha: [], n: 0, ch: new Uint8Array(0) };
  const classes = new Map<string, number>();
  for (const f of [f1, f2]) {
    f.n = f.recs.length;
    f.ch = new Uint8Array(f.n + 2);
    f.ha = f.recs.map((r) => {
      let c = classes.get(r);
      if (c === undefined) classes.set(r, (c = classes.size));
      return c;
    });
  }
  diff(f1, f2);
  compact(f1, f2);
  compact(f2, f1);
  const changes = script(f1, f2);
  let out = "";
  let func = "";
  let funcPrev = -1;
  for (let k = 0; k < changes.length; ) {
    let last = k;
    while (last + 1 < changes.length && changes[last + 1]!.i1 - (changes[last]!.i1 + changes[last]!.chg1) <= 2 * CONTEXT) last++;
    const first = changes[k]!;
    const end = changes[last]!;
    let s1 = max(first.i1 - CONTEXT, 0);
    let s2 = max(first.i2 - CONTEXT, 0);
    const lctx = min(CONTEXT, f1.n - (end.i1 + end.chg1), f2.n - (end.i2 + end.chg2));
    const e1 = end.i1 + end.chg1 + lctx;
    const e2 = end.i2 + end.chg2 + lctx;
    for (let l = s1 - 1; l !== funcPrev && l >= 0 && l < f1.n; l--) {
      const name = funcName(f1.recs[l]!);
      if (name !== null) {
        func = name;
        break;
      }
    }
    funcPrev = s1 - 1;
    out += `@@ -${range(s1 + 1, e1 - s1)} +${range(s2 + 1, e2 - s2)} @@${func ? " " + func : ""}\n`;
    for (; s2 < first.i2; s2++) out += emit(" ", f2.recs[s2]!);
    for (let x = k; ; x++) {
      const c = changes[x]!;
      for (; s1 < c.i1 && s2 < c.i2; s1++, s2++) out += emit(" ", f2.recs[s2]!);
      for (s1 = c.i1; s1 < c.i1 + c.chg1; s1++) out += emit("-", f1.recs[s1]!);
      for (s2 = c.i2; s2 < c.i2 + c.chg2; s2++) out += emit("+", f2.recs[s2]!);
      if (x === last) break;
      s1 = c.i1 + c.chg1;
      s2 = c.i2 + c.chg2;
    }
    for (s2 = end.i2 + end.chg2; s2 < e2; s2++) out += emit(" ", f2.recs[s2]!);
    k = last + 1;
  }
  return out;
}

// --- per-file patches ---

export interface FilePatch {
  /** The old name; `null` for an added file. */
  a: string | null;
  /** The new name; `null` for a deleted file. */
  b: string | null;
  patch: string;
}

const ZERO = "0000000";
const MODE = "100644";
const abbrev = (id: string): string => id.slice(0, 7);

/** Git's quoting of an unusual path (`quote_c_style`): in double quotes, with C escapes and octal bytes. */
function quote(prefix: string, name: string): string {
  const path = prefix + name;
  if (!/[\x00-\x1f"\\\x7f-\u{10ffff}]/u.test(path)) return path;
  const esc: Record<string, string> = { "\x07": "\\a", "\b": "\\b", "\t": "\\t", "\n": "\\n", "\v": "\\v", "\f": "\\f", "\r": "\\r", '"': '\\"', "\\": "\\\\" };
  let out = '"';
  for (const byte of enc.encode(path)) {
    const c = String.fromCharCode(byte);
    if (esc[c] !== undefined) out += esc[c];
    else if (byte < 0x20 || byte >= 0x7f) out += "\\" + byte.toString(8).padStart(3, "0");
    else out += c;
  }
  return out + '"';
}

/** `git diff -M a b` for two trees (name → blob id), one patch per changed file, in git's order. */
export function treeDiff(a: Record<string, string>, b: Record<string, string>, blob: (id: string) => string): FilePatch[] {
  const renames = detectRenames(a, b, blob);
  const from = new Set(renames.map((r) => r.from));
  const to = new Map(renames.map((r) => [r.to, r]));
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort(byName);
  const out: FilePatch[] = [];
  for (const name of names) {
    const ia = Object.hasOwn(a, name) ? a[name]! : null;
    const ib = Object.hasOwn(b, name) ? b[name]! : null;
    if (ia === ib) continue;
    if (ib === null && from.has(name)) continue;
    const r = to.get(name);
    const old = r ? r.from : ia === null ? null : name;
    const now = ib === null ? null : name;
    const oldId = r ? a[r.from]! : ia;
    const pa = old ?? now!;
    const pb = now ?? old!;
    let head = `diff --git ${quote("a/", pa)} ${quote("b/", pb)}\n`;
    if (old === null) head += `new file mode ${MODE}\n`;
    else if (now === null) head += `deleted file mode ${MODE}\n`;
    if (r) head += `similarity index ${r.similarity}%\nrename from ${quote("", r.from)}\nrename to ${quote("", r.to)}\n`;
    if (oldId === ib) {
      out.push({ a: old, b: now, patch: head });
      continue;
    }
    head += `index ${oldId === null ? ZERO : abbrev(oldId)}..${ib === null ? ZERO : abbrev(ib)}${old !== null && now !== null ? ` ${MODE}` : ""}\n`;
    const ta = oldId === null ? "" : blob(oldId);
    const tb = ib === null ? "" : blob(ib);
    const fa = old === null ? "/dev/null" : quote("a/", old);
    const fb = now === null ? "/dev/null" : quote("b/", now);
    if (isBinary(ta) || isBinary(tb)) {
      out.push({ a: old, b: now, patch: `${head}Binary files ${fa} and ${fb} differ\n` });
      continue;
    }
    const body = hunks(ta, tb);
    out.push({ a: old, b: now, patch: body ? `${head}--- ${fa}\n+++ ${fb}\n${body}` : head });
  }
  return out;
}
