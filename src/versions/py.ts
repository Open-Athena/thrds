/**
 * Python string semantics the engine needs to match `thrds.versions` exactly: what `str.split()` / `strip()` call
 * whitespace, what `re`'s `\w` matches on a `str` pattern, and lengths in code points rather than UTF-16 units.
 */

/** `str.isspace()`'s characters: Python's `\s`, `split()` and `strip()`. JS's `\s` differs (it has U+FEFF, lacks
 * U+001C–U+001F). */
export const WS = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
/** Python's `\w` on a `str` pattern: letters, numbers (any script) and `_`. Needs the `u` flag. */
export const W = "\\p{L}\\p{N}_";

const WS_RE = new RegExp(`[${WS}]`, "u");
const SPLIT_RE = new RegExp(`[${WS}]+`, "u");
const LSTRIP_RE = new RegExp(`^[${WS}]+`, "u");
const RSTRIP_RE = new RegExp(`[${WS}]+$`, "u");

export const isSpace = (c: string): boolean => WS_RE.test(c);

/** `s.split()`: runs of whitespace, no empty strings. */
export function split(s: string): string[] {
  const out = s.split(SPLIT_RE);
  if (out.length && out[0] === "") out.shift();
  if (out.length && out[out.length - 1] === "") out.pop();
  return out;
}

/** `s.strip(chars)` / `lstrip` / `rstrip`: whitespace without `chars`, else any of `chars`. */
export function strip(s: string, chars?: string): string {
  return rstrip(lstrip(s, chars), chars);
}

export function lstrip(s: string, chars?: string): string {
  if (chars === undefined) return s.replace(LSTRIP_RE, "");
  let i = 0;
  while (i < s.length && chars.includes(s[i]!)) i++;
  return s.slice(i);
}

export function rstrip(s: string, chars?: string): string {
  if (chars === undefined) return s.replace(RSTRIP_RE, "");
  let i = s.length;
  while (i > 0 && chars.includes(s[i - 1]!)) i--;
  return s.slice(0, i);
}

/** `len(s)`: code points. */
export const len = (s: string): number => {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
};

/** `s.expandtabs(tabsize)` for a run of leading indentation (spaces and tabs). */
export function expandTabs(s: string, tabsize = 8): string {
  let out = "";
  for (const c of s) {
    if (c === "\t") out += " ".repeat(tabsize - (out.length % tabsize));
    else if (c === "\n" || c === "\r") out += c;
    else out += c;
  }
  return out;
}

/** `json.dumps(o, sort_keys=True)`-like: equal for equal values whatever their keys' order. Only for keys and
 * comparisons, never output. */
export function sortedJson(o: unknown): string {
  return JSON.stringify(o, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) out[k] = (v as Record<string, unknown>)[k];
      return out;
    }
    return v;
  });
}

/** Deep equality of JSON-shaped values (Python's `==` on dicts, lists and scalars). */
export function eq(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => eq(x, bb[i]));
  }
  const ka = Object.keys(a as object).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b as object).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => eq((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** `f'{n:02d}'`. */
export const pad2 = (n: number): string => (n < 0 ? "-" + String(-n).padStart(2, "0") : String(n).padStart(2, "0"));

const NONPRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;

/** `repr(s)` for a `str` (or `None` for `null`), as Python's f-string `!r` writes it into error messages. */
export function repr(s: string | null | undefined): string {
  if (s === null || s === undefined) return "None";
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = quote;
  for (const c of s) {
    if (c === "\\") out += "\\\\";
    else if (c === quote) out += "\\" + quote;
    else if (c === "\t") out += "\\t";
    else if (c === "\n") out += "\\n";
    else if (c === "\r") out += "\\r";
    else if (c !== " " && NONPRINTABLE.test(c)) {
      const cp = c.codePointAt(0)!;
      out += cp < 0x100 ? "\\x" + cp.toString(16).padStart(2, "0") : cp < 0x10000 ? "\\u" + cp.toString(16).padStart(4, "0") : "\\U" + cp.toString(16).padStart(8, "0");
    } else out += c;
  }
  return out + quote;
}

/** `repr(list_of_str)`. */
export const reprList = (xs: string[]): string => `[${xs.map(repr).join(", ")}]`;

function dumpsStr(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    const code = s.charCodeAt(i);
    if (c === '"') out += '\\"';
    else if (c === "\\") out += "\\\\";
    else if (c === "\n") out += "\\n";
    else if (c === "\r") out += "\\r";
    else if (c === "\t") out += "\\t";
    else if (c === "\b") out += "\\b";
    else if (c === "\f") out += "\\f";
    else if (code < 0x20 || code > 0x7f) out += "\\u" + code.toString(16).padStart(4, "0");
    else out += c;
  }
  return out + '"';
}

/** `json.dumps(o, sort_keys=…)` with its default `', '` / `': '` separators and `ensure_ascii`: where the string
 * itself is content (`thrds.versions._el_plain` of an element that isn't text, a link or an emoji). */
export function dumps(o: unknown, sortKeys = false): string {
  if (o === null || o === undefined) return "null";
  if (o === true) return "true";
  if (o === false) return "false";
  if (typeof o === "number") return Number.isInteger(o) ? String(o) : String(o);
  if (typeof o === "string") return dumpsStr(o);
  if (Array.isArray(o)) return "[" + o.map((x) => dumps(x, sortKeys)).join(", ") + "]";
  const keys = Object.keys(o as object).filter((k) => (o as Record<string, unknown>)[k] !== undefined);
  if (sortKeys) keys.sort();
  return "{" + keys.map((k) => `${dumpsStr(k)}: ${dumps((o as Record<string, unknown>)[k], sortKeys)}`).join(", ") + "}";
}

/** Python's truthiness: `None`, `False`, `0`, `''`, `[]` and `{}` are false. */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  return true;
}

/** `str(v)` for the scalars a `thrds.yml` holds. */
export function str(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  return String(v);
}

/** `repr(v)` for a scalar: a string quoted, `None`, numbers and booleans as Python writes them. */
export const reprAny = (v: unknown): string => (typeof v === "string" ? repr(v) : str(v));

export const isDict = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
