/**
 * The body `SlackClient.post` sends for a message (`thrds.slack.SlackClient.message_payload`, offline, with the
 * client's defaults): `text` as Slack mrkdwn (`thrds.mrkdwn.to_slack`), and `blocks` when the message has tables, lists
 * (`thrds.richblocks`), trailing images, or is too long for `text`. The version viewer draws its `slack` and `blocks`
 * views from it.
 */
import { imageBlock, splitTrailingImages, type ImageRef } from "./images.js";
import { inlineElements, type El } from "./inline.js";
import { expandTabs, len, rstrip, split, strip, W, WS } from "./py.js";
import { isTable, splitTables, tableMarkdown, tableToBlock, type Segment } from "./tables.js";

const { floor } = Math;

export const SLACK_MESSAGE_LIMIT = 4000;
export const SLACK_SECTION_LIMIT = 3000;
export const SLACK_BLOCKS_LIMIT = 50;

// --- mrkdwn ---

const MD_EMOJI_IMG = /!\[:([a-z0-9_+-]+):\]\([^)]+\)/g;
const MD_LINK = /\[([^\]]+)\]\(([^)]+)\)/g;
const MD_BOLD = /\*\*([^*]+)\*\*/g;
const MD_ITALIC = new RegExp(`(?<![*${W}])\\*(?!\\*)([^*${WS}](?:[^*\\n]*[^*${WS}])?)\\*(?![*${W}])`, "gu");
const MD_STRIKE = new RegExp(`~~([^~${WS}](?:[^~\\n]*[^~${WS}])?)~~`, "gu");

/** `to_slack(text)`: local Markdown's emphasis, links and emoji images as Slack mrkdwn. */
export function toSlack(text: string): string {
  return text
    .replace(MD_EMOJI_IMG, ":$1:")
    .replace(MD_LINK, "<$2|$1>")
    .replace(MD_ITALIC, "_$1_")
    .replace(MD_BOLD, "*$1*")
    .replace(MD_STRIKE, "~$1~");
}

// --- rich_text blocks (`thrds.richblocks`) ---

const ITEM_RE = new RegExp(`^([ \\t]*)(?:([-*+])|(\\p{Nd}{1,9})[.)])[ \\t]+([^${WS}][^\\n]*)$`, "u");
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
const QUOTE_RE = /^ {0,3}> ?([^\n]*)$/;

/** Python's `int()` of a run of (Unicode) decimal digits. */
function pyInt(digits: string): number {
  let n = 0;
  for (const c of digits) {
    let cp = c.codePointAt(0)!;
    let k = 0;
    while (/\p{Nd}/u.test(String.fromCodePoint(cp - 1))) {
      cp--;
      k++;
    }
    n = n * 10 + (k % 10);
  }
  return n;
}

interface Item {
  level: number;
  ordered: boolean;
  number: number;
  text: string;
}

const indent = (s: string): number => len(expandTabs(s, 4));

function closes(line: string, fence: string): boolean {
  const m = FENCE_RE.exec(line);
  return m !== null && m[1]![0] === fence[0] && m[1]!.length >= fence.length && !strip(strip(line), fence[0]);
}

function startsList(line: string, para: string[]): boolean {
  const m = ITEM_RE.exec(line);
  if (m === null) return false;
  if (m[3] === undefined || pyInt(m[3]) === 1) return true;
  return !para.length || !strip(para[para.length - 1]!);
}

function listRun(lines: string[], i: number): [Item[], number] {
  const items: Item[] = [];
  let stack: number[] = [];
  let topOrdered = false;
  while (i < lines.length) {
    const line = lines[i]!;
    const m = ITEM_RE.exec(line);
    if (m !== null) {
      const ind = indent(m[1]!);
      if (!items.length && ind >= 2) {
        stack = [];
        for (let k = 0; k < ind - 1; k += 4) stack.push(k);
      }
      while (stack.length && ind < stack[stack.length - 1]!) stack.pop();
      if (!stack.length || ind >= stack[stack.length - 1]! + 2) stack.push(ind);
      items.push({ level: stack.length - 1, ordered: m[2] === undefined, number: m[3] === undefined ? 1 : pyInt(m[3]), text: rstrip(m[4]!) });
      if (stack.length === 1) topOrdered = m[2] === undefined;
      i++;
    } else if (!strip(line)) {
      let j = i;
      while (j < lines.length && !strip(lines[j]!)) j++;
      const nxt = j < lines.length ? ITEM_RE.exec(lines[j]!) : null;
      if (nxt === null || (indent(nxt[1]!) < stack[0]! + 2 && (nxt[2] === undefined) !== topOrdered)) break;
      i = j;
    } else if (FENCE_RE.test(line) || QUOTE_RE.test(line)) {
      break;
    } else {
      items[items.length - 1]!.text += "\n" + strip(line);
      i++;
    }
  }
  return [items, i];
}

function numbered(items: Item[]): Item[] {
  const counts = new Map<number, [boolean, number]>();
  return items.map((it) => {
    for (const level of [...counts.keys()]) if (level > it.level) counts.delete(level);
    const prev = counts.get(it.level);
    const number = prev !== undefined && prev[0] === it.ordered ? prev[1] : it.number;
    counts.set(it.level, [it.ordered, number + 1]);
    return { ...it, number };
  });
}

function listElements(items: Item[]): El[] {
  const out: El[] = [];
  let group: Item[] = [];
  const flush = () => {
    if (!group.length) return;
    const { level, ordered } = group[0]!;
    const el: El = {
      type: "rich_text_list",
      style: ordered ? "ordered" : "bullet",
      elements: group.map((it) => ({ type: "rich_text_section", elements: inlineElements(it.text, false) })),
    };
    if (level) el.indent = level;
    if (ordered && group[0]!.number !== 1) el.offset = group[0]!.number - 1;
    out.push(el);
    group = [];
  };
  for (const it of numbered(items)) {
    const head = group[0];
    if (head && (head.level !== it.level || head.ordered !== it.ordered)) flush();
    group.push(it);
  }
  flush();
  return out;
}

type Token = ["para", string[]] | ["list", Item[]] | ["quote", string[]] | ["pre", [string, string]];

function tokens(md: string): Token[] {
  const lines = md.split("\n");
  const out: Token[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(["para", para]);
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const m = FENCE_RE.exec(line);
    if (m !== null) {
      flush();
      const fence = m[1]!;
      const info = split(m[2]!);
      let j = i + 1;
      while (j < lines.length && !closes(lines[j]!, fence)) j++;
      out.push(["pre", [info[0] ?? "", lines.slice(i + 1, j).join("\n")]]);
      i = j + 1;
    } else if (QUOTE_RE.test(line)) {
      flush();
      const quoted: string[] = [];
      let q: RegExpExecArray | null;
      while (i < lines.length && (q = QUOTE_RE.exec(lines[i]!)) !== null) {
        quoted.push(q[1]!);
        i++;
      }
      out.push(["quote", quoted]);
    } else if (startsList(line, para)) {
      flush();
      const [items, next] = listRun(lines, i);
      out.push(["list", items]);
      i = next;
    } else {
      para.push(line);
      i++;
    }
  }
  flush();
  return out;
}

/** `has_list(md)`: whether `md` has a Markdown list outside its code fences. */
export const hasList = (md: string): boolean => tokens(md).some(([kind]) => kind === "list");

function section(lines: string[], prev: string | null, followed: boolean): string | null {
  let lead = 0;
  while (lead < lines.length && !strip(lines[lead]!)) lead++;
  let trail = 0;
  while (trail < lines.length - lead && !strip(lines[lines.length - 1 - trail]!)) trail++;
  const core = lines.slice(lead, lines.length - trail);
  if (!core.length) return prev !== null && followed ? "\n\n" : null;
  let text = core.join("\n");
  if (prev === "rich_text_preformatted") text = (lead ? "\n\n" : "\n") + text;
  if (followed && trail) text += "\n\n";
  return text;
}

/** `richblocks.block(md)`: `md` as a `rich_text` block. */
export function richTextBlock(md: string): El {
  const toks = tokens(md);
  const out: El[] = [];
  toks.forEach((tok, n) => {
    if (tok[0] === "list") out.push(...listElements(tok[1]));
    else if (tok[0] === "quote") {
      const leaves = inlineElements(tok[1].join("\n"), false);
      if (leaves.length) out.push({ type: "rich_text_quote", elements: leaves });
    } else if (tok[0] === "pre") {
      const [language, code] = tok[1];
      const el: El = { type: "rich_text_preformatted", elements: code ? [{ type: "text", text: code }] : [] };
      if (language) el.language = language;
      out.push(el);
    } else {
      const text = section(tok[1], out.length ? (out[out.length - 1]!.type as string) : null, n + 1 < toks.length);
      if (text !== null) out.push({ type: "rich_text_section", elements: inlineElements(text, false) });
    }
  });
  return { type: "rich_text", elements: out };
}

// --- sections and the fallback text ---

function lineChunks(para: string): string[] {
  const out: string[] = [];
  for (const line of para.split("\n")) {
    if (len(line) > SLACK_SECTION_LIMIT) {
      throw new Error(`Message body has a line over Slack's ${SLACK_SECTION_LIMIT}-char section limit (${len(line)} chars)`);
    }
    if (out.length && len(out[out.length - 1]!) + 1 + len(line) <= SLACK_SECTION_LIMIT) out[out.length - 1] += "\n" + line;
    else out.push(line);
  }
  return out;
}

/** `section_blocks(text, lines=True)`: wire mrkdwn as `section` blocks of at most `SLACK_SECTION_LIMIT` characters,
 * split at blank lines, a longer paragraph at its line breaks. */
export function sectionBlocks(text: string): El[] {
  const chunks: string[] = [];
  for (const para of text.split("\n\n")) {
    if (len(para) > SLACK_SECTION_LIMIT) chunks.push(...lineChunks(para));
    else if (chunks.length && len(chunks[chunks.length - 1]!) + 2 + len(para) <= SLACK_SECTION_LIMIT) chunks[chunks.length - 1] += "\n\n" + para;
    else chunks.push(para);
  }
  return chunks.map((c) => ({ type: "section", text: { type: "mrkdwn", text: c } }));
}

const enc = new TextEncoder();

/** `stored_bytes(text)`: Slack's count against `SLACK_MESSAGE_LIMIT`: UTF-8 bytes, each `&` as `&amp;`. */
export const storedBytes = (text: string): number => enc.encode(text).length + 4 * (text.split("&").length - 1);

/** `fallback_text(wire)`: a block message's `text`, cut at a line break to fit `SLACK_MESSAGE_LIMIT`. */
export function fallbackText(wire: string): string {
  if (storedBytes(wire) <= SLACK_MESSAGE_LIMIT) return wire;
  let room = SLACK_MESSAGE_LIMIT - storedBytes("…");
  const chars = Array.from(wire);
  let end = 0;
  for (const c of chars) {
    room -= storedBytes(c);
    if (room < 0) break;
    end++;
  }
  const head = chars.slice(0, end).join("");
  const cut = head.lastIndexOf("\n");
  return cut > 0 ? head.slice(0, cut) + "\n…" : head + "…";
}

// --- the payload ---

export interface PayloadOptions {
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

const bustToken = (): string => String(floor(Date.now() / 1000 / 60));

/** `message_payload(content)`: `text`, `blocks` when it has any, and the unfurl flags. Throws where `post` would
 * refuse the message (a table past Slack's limits, an image-only body, too many blocks). */
export function messagePayload(content: string, opts: PayloadOptions = {}): Record<string, unknown> {
  const { richLists = true, tableWrap = true, fileId = () => "" } = opts;
  const [body, images] = splitTrailingImages(content);
  const segments: Segment[] = splitTables(body);
  const tables = segments.some(isTable);
  const rich = richLists && segments.some((s) => !isTable(s) && hasList(s));
  const wire = toSlack(tables ? segments.map((s) => (isTable(s) ? tableMarkdown(s, { comment: false }) : s)).join("\n\n") : body);
  const data: Record<string, unknown> = { text: wire, unfurl_links: false, unfurl_media: false };
  const imageBlocks = () => {
    const token = opts.bust ?? bustToken();
    return images.map((ref) => imageBlock(ref, token, fileId));
  };
  if (tables || rich) {
    const blocks: El[] = [];
    let n = 0;
    for (const seg of segments) {
      if (isTable(seg)) blocks.push(tableToBlock(seg, { wrap: tableWrap, name: `Table ${++n}` }) as El);
      else if (rich) blocks.push(richTextBlock(seg));
      else blocks.push(...sectionBlocks(toSlack(seg)));
    }
    blocks.push(...(imageBlocks() as El[]));
    if (blocks.length > SLACK_BLOCKS_LIMIT) throw new Error(`Message has ${blocks.length} blocks, over Slack's ${SLACK_BLOCKS_LIMIT}`);
    data.blocks = blocks;
    data.text = fallbackText(wire);
  } else if (images.length || len(wire) > SLACK_MESSAGE_LIMIT) {
    if (!strip(wire)) throw new Error("Message is only image lines; Slack needs body text alongside image blocks — add at least one line");
    const blocks = [...sectionBlocks(wire), ...imageBlocks()];
    data.blocks = blocks;
    data.text = fallbackText(wire);
    if (blocks.length > SLACK_BLOCKS_LIMIT) throw new Error(`Message has ${blocks.length} blocks, over Slack's ${SLACK_BLOCKS_LIMIT}`);
  }
  return data;
}
