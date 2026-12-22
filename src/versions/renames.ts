/**
 * Rename detection between two flat trees, as `git diff -M` does it (`diffcore-rename.c`): a file gone from `a` and
 * one new in `b` pair when their contents are at least half the same. Identical blobs pair first; then each new file
 * keeps its best 4 candidates, and all candidates pair greedily, best score first, each file used once.
 *
 * The score is git's: the bytes of `b`'s file found in `a`'s, by chunks (a line, or 64 bytes) hashed as git hashes
 * them, over the larger file's size; files whose sizes differ by more than half aren't scored. Equal scores pair in
 * name order, where git's `qsort` order is unspecified.
 */

const MAX_SCORE = 60000;
const MIN_SCORE = 30000;
const HASHBASE = 107927;
const CANDIDATES = 4;
const enc = new TextEncoder();

/** Git's `buffer_is_binary`: a NUL in the first 8,000 bytes. */
export function isBinary(text: string): boolean {
  return enc.encode(text.slice(0, 8000)).subarray(0, 8000).includes(0);
}

/** `hash_chars`: byte counts per chunk hash. */
function spans(bytes: Uint8Array, text: boolean): Map<number, number> {
  const out = new Map<number, number>();
  let n = 0;
  let a1 = 0;
  let a2 = 0;
  const add = () => {
    const h = ((a1 + (Math.imul(a2, 0x61) >>> 0)) >>> 0) % HASHBASE;
    out.set(h, (out.get(h) ?? 0) + n);
  };
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i]!;
    const old1 = a1;
    if (text && c === 0x0d && i + 1 < bytes.length && bytes[i + 1] === 0x0a) continue;
    a1 = ((a1 << 7) ^ (a2 >>> 25)) >>> 0;
    a2 = ((a2 << 7) ^ (old1 >>> 25)) >>> 0;
    a1 = (a1 + c) >>> 0;
    if (++n < 64 && c !== 0x0a) continue;
    add();
    n = 0;
    a1 = a2 = 0;
  }
  if (n > 0) add();
  return out;
}

interface Content {
  bytes: Uint8Array;
  spans?: Map<number, number>;
  binary: boolean;
}

/** `estimate_similarity`: out of `MAX_SCORE`, 0 below the size cut-off. */
function score(src: Content, dst: Content): number {
  const max = Math.max(src.bytes.length, dst.bytes.length);
  const min = Math.min(src.bytes.length, dst.bytes.length);
  if (max * (MAX_SCORE - MIN_SCORE) < (max - min) * MAX_SCORE) return 0;
  src.spans ??= spans(src.bytes, !src.binary);
  dst.spans ??= spans(dst.bytes, !dst.binary);
  let copied = 0;
  for (const [h, n] of src.spans) copied += Math.min(n, dst.spans.get(h) ?? 0);
  return dst.bytes.length ? Math.floor((copied * MAX_SCORE) / max) : 0;
}

/** Byte order of two names, as git sorts paths. */
export function byName(x: string, y: string): number {
  const a = enc.encode(x);
  const b = enc.encode(y);
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

export interface Rename {
  from: string;
  to: string;
  /** Git's similarity index, in percent. */
  similarity: number;
}

/** The files renamed from tree `a` to tree `b` (name → blob id), by destination name. */
export function detectRenames(a: Record<string, string>, b: Record<string, string>, blob: (id: string) => string): Rename[] {
  const gone = Object.keys(a).filter((n) => !Object.hasOwn(b, n)).sort(byName);
  const added = Object.keys(b).filter((n) => !Object.hasOwn(a, n)).sort(byName);
  const out: Rename[] = [];
  const usedA = new Set<string>();
  const usedB = new Set<string>();
  for (const nb of added) {
    const na = gone.find((n) => !usedA.has(n) && a[n] === b[nb]);
    if (na !== undefined) {
      out.push({ from: na, to: nb, similarity: 100 });
      usedA.add(na);
      usedB.add(nb);
    }
  }
  const contents = new Map<string, Content>();
  const content = (id: string): Content => {
    let c = contents.get(id);
    if (c === undefined) {
      const text = blob(id);
      contents.set(id, (c = { bytes: enc.encode(text), binary: isBinary(text) }));
    }
    return c;
  };
  const scored: [number, string, string][] = [];
  for (const nb of added) {
    if (usedB.has(nb)) continue;
    const best: [number, string, string][] = [];
    for (const na of gone) {
      if (usedA.has(na)) continue;
      const s = score(content(a[na]!), content(b[nb]!));
      if (s >= MIN_SCORE) best.push([s, na, nb]);
    }
    best.sort((x, y) => y[0] - x[0]);
    scored.push(...best.slice(0, CANDIDATES));
  }
  scored.sort((x, y) => y[0] - x[0] || byName(x[2], y[2]) || byName(x[1], y[1]));
  for (const [s, na, nb] of scored) {
    if (usedA.has(na) || usedB.has(nb)) continue;
    out.push({ from: na, to: nb, similarity: Math.floor((s * 100) / MAX_SCORE) });
    usedA.add(na);
    usedB.add(nb);
  }
  return out.sort((x, y) => byName(x.to, y.to));
}
