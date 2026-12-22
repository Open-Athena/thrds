/**
 * A message's Markdown as the blocks Slack shows (`thrds.versions.Block` / `parse_blocks`): prose with its inline
 * elements, fenced code, tables, a trailing run of images, and rules.
 */
import { emojize } from "./emoji.js";
import { imageLine, splitTrailingImages } from "./images.js";
import { inlineElements, type El } from "./inline.js";
import { dumps, expandTabs, rstrip, sortedJson, strip, W, WS } from "./py.js";
import { isTable, splitTables, tableMarkdown, type Align, type Segment } from "./tables.js";

export const PROSE_KINDS = new Set(["para", "item", "heading", "quote"]);

export interface Block {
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

const block = (kind: string, md: string, rest: Partial<Block> = {}): Block => ({
  kind,
  md,
  prefix: "",
  level: 0,
  els: [],
  lang: "",
  lines: [],
  rows: [],
  aligns: [],
  url: "",
  alt: "",
  ...rest,
});

// --- tokens and keys ---

export type Token = [El, string];

/** A word or a run of punctuation with the spaces after it, a newline, or leading spaces. */
const TOKEN_RE = new RegExp(`(?:[${W}]+|[^${W}${WS}]+)[ \\t]*|\\n|[ \\t]+`, "gu");

/** `_tokens(els, prefix, ws)`: `[element, key]` per token. */
export function tokens(els: El[], prefix = "", ws = false): Token[] {
  const out: Token[] = [];
  if (prefix) out.push([{ type: "text", text: prefix, prefix: true }, JSON.stringify(["p", ws ? prefix : strip(prefix)])]);
  for (const el of els) {
    if (el.type !== "text") {
      out.push([el, sortedJson(el)]);
      continue;
    }
    for (const m of (el.text as string).matchAll(TOKEN_RE)) {
      const tok = m[0];
      const core = rstrip(tok, " \t");
      const keyText = ws ? tok : core ? core + (core !== tok ? " " : "") : " ";
      out.push([{ ...el, text: tok }, JSON.stringify(["t", el.style ?? null, keyText])]);
    }
  }
  return out;
}

/** `_el_plain(el)`: an element's text, for similarity and run lengths. */
export function elPlain(el: El): string {
  switch (el.type) {
    case "text":
      return el.text as string;
    case "link":
      return (el.text as string | undefined) || (el.url as string);
    case "emoji":
      return `:${el.name as string}:`;
    default:
      return dumps(el, true);
  }
}

const keyCache = new WeakMap<Block, [string?, string?]>();

/** `Block.key(ws)`: equal for blocks Slack would show the same. */
export function blockKey(b: Block, ws = false): string {
  let cached = keyCache.get(b);
  if (!cached) keyCache.set(b, (cached = []));
  const at = ws ? 1 : 0;
  if (cached[at] !== undefined) return cached[at]!;
  let body: unknown;
  if (b.kind === "item") body = [ws ? b.prefix : strip(b.prefix), b.level, tokens(b.els, "", ws).map(([, k]) => k)];
  else if (PROSE_KINDS.has(b.kind)) body = [b.prefix, tokens(b.els, "", ws).map(([, k]) => k)];
  else if (b.kind === "code") body = [b.lang, ws ? b.lines : b.lines.map((l) => rstrip(l))];
  else if (b.kind === "table") body = [b.rows, b.aligns];
  else if (b.kind === "image") body = [b.url, b.alt];
  else body = [];
  return (cached[at] = JSON.stringify([b.kind, body]));
}

/** `Block.plain()`: the block's text, for similarity. */
export function blockPlain(b: Block): string {
  if (PROSE_KINDS.has(b.kind)) return b.prefix + b.els.map(elPlain).join("");
  if (b.kind === "code") return b.lines.join("\n");
  if (b.kind === "table") return b.rows.map((r) => r.join(" | ")).join("\n");
  if (b.kind === "image") return `${b.alt} ${b.url}`;
  return b.md;
}

/** A prose block's text without its marker, so two items don't share a word for their `-`. */
export const blockBody = (b: Block): string => b.els.map(elPlain).join("");

// --- parsing ---

/** `elements(md)`: inline Markdown as `rich_text` elements, standard emoji with their `unicode`. */
export function elements(md: string): El[] {
  return inlineElements(md).map((el) => {
    if (el.type !== "emoji") return el;
    const u = emojize(el.name as string);
    return u === undefined ? el : { ...el, unicode: u };
  });
}

const prose = (kind: string, text: string, prefix = ""): Block => block(kind, prefix + text, { prefix, els: elements(text) });

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
const HEADING_RE = /^(#{1,6})[ \t]+([^\n]*)$/;
const RULE_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE_RE = /^ {0,3}> ?/;
const ITEM_RE = /^([ \t]*)([-*+]|\p{Nd}+[.)])[ \t]+([^\n]*)$/u;

const startsBlock = (line: string): boolean =>
  FENCE_RE.test(line) || HEADING_RE.test(line) || RULE_RE.test(line) || QUOTE_RE.test(line) || ITEM_RE.test(line);

function proseBlocks(text: string): Block[] {
  const lines = text.split("\n");
  const out: Block[] = [];
  let stack: number[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!strip(line)) {
      i++;
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = FENCE_RE.exec(line))) {
      const fence = m[1]!;
      let j = i + 1;
      while (j < lines.length) {
        const c = FENCE_RE.exec(lines[j]!);
        if (c && c[1]![0] === fence[0] && c[1]!.length >= fence.length && !strip(c[2]!)) break;
        j++;
      }
      out.push(block("code", lines.slice(i, j + 1).join("\n"), { lang: strip(m[2]!), lines: lines.slice(i + 1, j) }));
      i = j + 1;
      continue;
    }
    if (RULE_RE.test(line)) {
      out.push(block("rule", strip(line)));
      i++;
      continue;
    }
    if ((m = HEADING_RE.exec(line))) {
      out.push(prose("heading", rstrip(m[2]!), m[1]! + " "));
      i++;
      continue;
    }
    if (QUOTE_RE.test(line)) {
      let j = i;
      const body: string[] = [];
      while (j < lines.length && QUOTE_RE.test(lines[j]!)) {
        body.push(rstrip(lines[j]!.replace(QUOTE_RE, "")));
        j++;
      }
      const b = prose("quote", body.join("\n"));
      b.md = lines.slice(i, j).join("\n");
      out.push(b);
      i = j;
      continue;
    }
    if ((m = ITEM_RE.exec(line))) {
      const body = [rstrip(m[3]!)];
      let j = i + 1;
      while (j < lines.length && strip(lines[j]!) && " \t".includes(lines[j]![0]!) && !startsBlock(lines[j]!)) {
        body.push(strip(lines[j]!));
        j++;
      }
      const b = prose("item", body.join("\n"), `${m[1]}${m[2]} `);
      b.md = lines.slice(i, j).join("\n");
      const indent = expandTabs(m[1]!, 4).length;
      const last = out[out.length - 1];
      if (!last || last.kind !== "item") stack = [];
      while (stack.length && indent < stack[stack.length - 1]!) stack.pop();
      if (!stack.length || indent >= stack[stack.length - 1]! + 2) stack.push(indent);
      b.level = stack.length - 1;
      out.push(b);
      i = j;
      continue;
    }
    let j = i;
    const body: string[] = [];
    while (j < lines.length && strip(lines[j]!) && (j === i || !startsBlock(lines[j]!))) {
      body.push(rstrip(lines[j]!));
      j++;
    }
    out.push(prose("para", body.join("\n")));
    i = j;
  }
  return out;
}

const parsed = new Map<string, Block[]>();

/** `parse_blocks(md)`: cached, since the same message text recurs across commits (don't mutate the result). */
export function parseBlocks(md: string): Block[] {
  const hit = parsed.get(md);
  if (hit) return hit;
  const [body, images] = splitTrailingImages(md);
  let segments: Segment[];
  try {
    segments = splitTables(body);
  } catch {
    segments = body ? [body] : [];
  }
  const out: Block[] = [];
  for (const seg of segments) {
    if (isTable(seg)) {
      out.push(block("table", tableMarkdown(seg, { comment: false }), { rows: seg.rows.map((r) => r.map((c) => strip(c))), aligns: [...seg.aligns] }));
    } else {
      out.push(...proseBlocks(seg));
    }
  }
  for (const ref of images) out.push(block("image", imageLine(ref), { url: ref.url, alt: ref.alt }));
  if (parsed.size > 8192) parsed.clear();
  parsed.set(md, out);
  return out;
}
