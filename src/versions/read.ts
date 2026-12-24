/**
 * A Slack message as Slack stores it, read back as Markdown: `thrds.mrkdwn.to_markdown` (mrkdwn `text`),
 * `thrds.richtext` (`rich_text` blocks), `thrds.tableblock.cell_markdown` (`table` cells) and
 * `SlackClient._message_markdown` (which of them a body is read from), ported so a message reads here as `slck pull`
 * reads it. `tests/fixtures/slack-read.json` holds what the Python side gives for every input its own tests pass these.
 *
 * Unlike `_message_markdown`, `messageMarkdown` reads any app's message, not only a thrds draft: no draft chrome comes
 * off, and `context` blocks' text is read too (where an app puts a footer a review should see change).
 */
import { emojize } from "./emoji.js";
import { imageLine } from "./images.js";
import { inlineElements } from "./inline.js";
import { eq, lstrip, rstrip, strip, truthy, W, WS } from "./py.js";
import { tableMarkdown, type Align, type Table } from "./tables.js";

export type Json = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});

// --- mrkdwn (`thrds.mrkdwn`) ---

const FENCE_RE = /`{3,}/g;
const INFO_STRING_RE = new RegExp(`^[^${WS}]+$`, "u");
const SLACK_LINK_RE = /<((?:https?:\/\/|mailto:)[^>|]+)(?:\|([^>]+))?>/g;
const BOLD_RE = new RegExp(`(?<![*${W}])\\*([^${WS}*](?:[^*\\n]*[^${WS}*])?)\\*(?![*${W}])`, "gu");
const ITALIC_RE = new RegExp(`(?<![${W}])_([^${WS}_](?:[^_\\n]*[^${WS}_])?)_(?![${W}])`, "gu");
const STRIKE_RE = new RegExp(`(?<![~${W}])~([^${WS}~](?:[^~\\n]*[^${WS}~])?)~(?![~${W}])`, "gu");
/** `emoji.core._EMOJI_NAME_PATTERN`: what `emoji.emojize` reads between colons. */
const EMOJI_NAME_RE = new RegExp(
  `:([${W}\\-&.\u2019\u201d\u201c()!#*+,/\u00ab\u00bb\u0300\u0301\u0302\u0303\u0306\u0308\u030a\u0327\u064b\u064e\u064f\u0650\u0653\u0654\u3099\u30fb\u309a\u0655]+):`,
  "gu",
);
const VS_RE = /[\ufe0e\ufe0f]/g;

/** `slack_autolinked`: a link Slack made on its own (a bare domain, an email), read back as its text. */
export const slackAutolinked = (url: string, label: string | undefined | null): boolean =>
  !!label && (url === `http://${label}` || url === `mailto:${label}`);

/** `normalize_fences`: Slack's compact code fences re-inflated to CommonMark (newlines only). */
export function normalizeFences(text: string): string {
  const fences = [...text.matchAll(FENCE_RE)];
  if (fences.length < 2) return text;
  const out: string[] = [];
  let prevEnd = 0;
  for (let i = 0; i + 1 < fences.length; i += 2) {
    const opener = fences[i]!;
    const closer = fences[i + 1]!;
    const openEnd = opener.index + opener[0].length;
    out.push(text.slice(prevEnd, openEnd));
    let body = text.slice(openEnd, closer.index);
    if (body) {
      const nl = body.indexOf("\n");
      const infoString = nl >= 0 && INFO_STRING_RE.test(body.slice(0, nl));
      if (!body.startsWith("\n") && !infoString) out.push("\n");
      if (!body.endsWith("\n")) body += "\n";
    }
    out.push(body);
    prevEnd = closer.index;
  }
  out.push(text.slice(prevEnd));
  return out.join("");
}

/** `decode_emoji`: standard `:name:`s as their characters (custom ones stay names), variation selectors off. */
export const decodeEmoji = (text: string): string =>
  text.replace(EMOJI_NAME_RE, (m, name: string) => emojize(name.normalize("NFKC")) ?? m).replace(VS_RE, "");

/** `decode_entities`: what Slack HTML-encodes on storage. */
export const decodeEntities = (text: string): string => text.replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">");

/** `to_markdown`: Slack mrkdwn as the local Markdown dialect. */
export function toMarkdown(text: string): string {
  let s = normalizeFences(text);
  s = s.replace(SLACK_LINK_RE, (_, url: string, label: string | undefined) =>
    label === undefined ? url : slackAutolinked(url, label) ? label : `[${label}](${url})`,
  );
  s = s.replace(BOLD_RE, "**$1**").replace(ITALIC_RE, "*$1*").replace(STRIKE_RE, "~~$1~~");
  return decodeEmoji(decodeEntities(s));
}

// --- rich_text (`thrds.richtext`) ---

const LIST_INDENT = "    ";
const BLOCK_LEVEL = new Set(["rich_text_list", "rich_text_preformatted", "rich_text_quote"]);
const LAZY = new Set(["rich_text_list", "rich_text_quote"]);

type Emphasis = [boolean, boolean, boolean];

function emphasis(el: Json): Emphasis {
  const s = obj(el.style);
  return [truthy(s.bold), truthy(s.italic), truthy(s.strike)];
}

function wrap(text: string, [bold, italic, strike]: Emphasis): string {
  if (!(bold || italic || strike) || !strip(text)) return text;
  let core = strip(text);
  const lead = text.slice(0, text.length - lstrip(text).length);
  const trail = text.slice(rstrip(text).length);
  if (strike) core = `~~${core}~~`;
  if (bold) core = `**${core}**`;
  if (italic) core = `*${core}*`;
  return lead + core + trail;
}

const code = (text: string, style: unknown): string => (truthy(obj(style).code) ? `\`${text}\`` : text);

function link(el: Json): string {
  const url = str(el.url);
  const text = el.text;
  if (!truthy(text) || truthy(el.truncated) || text === url) return url;
  return `[${code(str(text), el.style)}](${url})`;
}

function emoji(el: Json): string {
  if (truthy(el.name)) return `:${str(el.name)}:`;
  if (truthy(el.unicode)) return str(el.unicode).split("-").map((cp) => String.fromCodePoint(parseInt(cp, 16))).join("");
  return "";
}

function leaf(el: Json): string {
  switch (el.type) {
    case "text":
      return code("text" in el ? str(el.text) : "", el.style);
    case "link":
      return link(el);
    case "emoji":
      return emoji(el);
    case "user":
      return `<@${str(el.user_id)}>`;
    case "channel":
      return `<#${str(el.channel_id)}>`;
    case "usergroup":
      return `<!subteam^${str(el.usergroup_id)}>`;
    case "broadcast":
      return `<!${"range" in el ? str(el.range) : "here"}>`;
    default:
      // A leaf of a type Slack adds later: whatever text it carries.
      return str(el.text);
  }
}

/** `_unlink`: each link Slack made on its own as its text, merged into the same-style text runs around it. */
function unlink(elements: Json[]): Json[] {
  const out: Json[] = [];
  for (let el of elements) {
    if (el.type === "link" && slackAutolinked(str(el.url), el.text as string | undefined)) {
      el = { type: "text", text: el.text, ...(truthy(el.style) ? { style: el.style } : {}) };
    }
    const prev = out[out.length - 1];
    if (el.type === "text" && prev !== undefined && prev.type === "text" && eq(truthy(prev.style) ? prev.style : {}, truthy(el.style) ? el.style : {})) {
      out[out.length - 1] = { ...prev, text: str(prev.text) + str(el.text) };
    } else {
      out.push(el);
    }
  }
  return out;
}

/** `_section`: leaves, with each run of the same emphasis wrapped as one span. */
function section(el: Json): string {
  const els = unlink(arr(el.elements));
  const out: string[] = [];
  for (let i = 0; i < els.length; ) {
    const key = emphasis(els[i]!);
    let j = i + 1;
    while (j < els.length && eq(emphasis(els[j]!), key)) j++;
    out.push(wrap(els.slice(i, j).map(leaf).join(""), key));
    i = j;
  }
  return out.join("");
}

function preformatted(el: Json): string {
  const body = unlink(arr(el.elements)).map(leaf).join("");
  const lang = str(el.language);
  return body.endsWith("\n") ? `\`\`\`${lang}\n${body}\`\`\`` : `\`\`\`${lang}\n${body}\n\`\`\``;
}

const quote = (el: Json): string =>
  section(el)
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");

/** `_unstrike`: a checked task item without the strikethrough Slack puts on all of its text. */
function unstrike(item: Json): Json {
  const leaves = arr(item.elements);
  if (!leaves.length || !leaves.every((c) => truthy(obj(c.style).strike))) return item;
  const plain = leaves.map((c) => {
    const style = Object.fromEntries(Object.entries(obj(c.style)).filter(([k]) => k !== "strike"));
    return Object.fromEntries(Object.entries({ ...c, style }).filter(([k, v]) => k !== "style" || truthy(v)));
  });
  return { ...item, elements: plain };
}

function list(el: Json): string {
  const ordered = el.style === "ordered";
  const checklist = truthy(el.checklist);
  const pad = LIST_INDENT.repeat(Number(el.indent ?? 0));
  const offset = Number(el.offset ?? 0);
  return arr(el.elements)
    .map((item, k) => {
      let marker = ordered ? `${k + offset + 1}. ` : "- ";
      if (checklist) {
        marker += truthy(item.checked) ? "[x] " : "[ ] ";
        if (truthy(item.checked)) item = unstrike(item);
      }
      return `${pad}${marker}${rstrip(section(item), " \t")}`;
    })
    .join("\n");
}

const RENDERERS = new Map<string, (el: Json) => string>([
  ["rich_text_section", section],
  ["rich_text_preformatted", preformatted],
  ["rich_text_quote", quote],
  ["rich_text_list", list],
]);

/** `render_elements`: one `rich_text` block's elements (a message's, or a table cell's) as Markdown. */
export function renderElements(elements: Json[]): string {
  const out: string[] = [];
  let prev: string | null = null;
  for (let n = 0; n < elements.length; n++) {
    const el = elements[n]!;
    const kind = str(el.type);
    // A list or fence starts a line of its own; Slack sends a nested list as a sibling block.
    if (BLOCK_LEVEL.has(kind) && out.length && !out[out.length - 1]!.endsWith("\n")) out.push("\n");
    let text = (RENDERERS.get(kind) ?? section)(el);
    if (prev !== null && LAZY.has(prev) && !BLOCK_LEVEL.has(kind)) {
      // Text after a list or quote is a paragraph of its own in Slack: a blank line before it.
      const stripped = lstrip(text, "\n");
      if (!stripped) {
        const following = n + 1 < elements.length ? str(elements[n + 1]!.type) : null;
        if (text.split("\n").length - 1 >= 2 && following !== null && BLOCK_LEVEL.has(following)) out.push("\n\n");
        continue;
      }
      text = stripped;
      out.push("\n\n");
    }
    out.push(text);
    prev = kind;
  }
  return decodeEmoji(decodeEntities(out.join("")));
}

/** `render`: the message's `rich_text` block as Markdown, `null` when it has none. */
export function renderRichText(blocks: Json[] | null | undefined): string | null {
  for (const b of blocks ?? []) if (b.type === "rich_text") return renderElements(arr(b.elements));
  return null;
}

// --- tables (`thrds.tableblock`) ---

const LITERAL_RE = /([\\`*_~[<:])/g;

/** `_literal`: `raw_text` verbatim, unless it would parse as markup, then escaped. */
function literal(text: string): string {
  const els = inlineElements(text);
  if (els.length === 0 || (els.length === 1 && eq(els[0], { type: "text", text }))) return text;
  return text.replace(LITERAL_RE, "\\$1");
}

function unbold(el: Json): Json {
  if ("elements" in el) return { ...el, elements: arr(el.elements).map(unbold) };
  const style = obj(el.style);
  if (!truthy(el.style) || !truthy(style.bold)) return el;
  return { ...el, style: Object.fromEntries(Object.entries(style).filter(([k]) => k !== "bold")) };
}

/** `cell_markdown`: a table cell as inline Markdown (`|` not yet escaped), line breaks as `<br>`. */
export function cellMarkdown(cell: Json, header = false): string {
  let md: string;
  if (cell.type === "raw_text") md = literal(strip(str(cell.text)));
  else if (cell.type === "rich_text") md = renderElements(header ? arr(cell.elements).map(unbold) : arr(cell.elements));
  else md = str(cell.text);
  return strip(md).replaceAll("\n", "<br>");
}

/** `from_block`: a `table` block as a `Table`; a ragged row is padded. */
export function tableFromBlock(block: Json): Table {
  const rows = (Array.isArray(block.rows) ? block.rows : []) as Json[][];
  const width = Math.max(0, ...rows.map((r) => r.length));
  const settings = (Array.isArray(block.column_settings) ? block.column_settings : []).map(obj);
  while (settings.length < width) settings.push({});
  return {
    table: true,
    rows: rows.map((row, i) => [...row.map((c) => cellMarkdown(c, i === 0)), ...Array<string>(width - row.length).fill("")]),
    aligns: settings.slice(0, width).map((s) => (s.align ?? null) as Align),
    wrap: settings.slice(0, width).map((s) => truthy(s.is_wrapped)),
  };
}

// --- a message (`SlackClient._message_markdown`) ---

const sectionText = (b: Json): string => str(obj(b.text).text);

/** A `context` block's text: its `mrkdwn` and `plain_text` elements, space-separated. */
function contextText(b: Json): string {
  return arr(b.elements)
    .map((e) => (e.type === "mrkdwn" ? toMarkdown(str(e.text)) : e.type === "plain_text" ? str(e.text) : ""))
    .filter((t) => t !== "")
    .join(" ");
}

/** `_block_by_block`: a body with tables, headers or dividers, several `rich_text` blocks, or `rich_text` beside a
 * `section`, reads block by block. */
function blockByBlock(blocks: Json[]): boolean {
  const kinds = blocks.map((b) => b.type);
  const richTexts = kinds.filter((k) => k === "rich_text").length;
  return kinds.some((k) => k === "table" || k === "header" || k === "divider") || richTexts > 1 || (richTexts > 0 && kinds.includes("section"));
}

/** `_markdown_by_block`: the body block by block in order, joined by blank lines. */
function markdownByBlock(blocks: Json[], tableWrap: boolean): string {
  const foreign = blocks.some((b) => b.type === "rich_text");
  const parts: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length) parts.push(toMarkdown(run.join("\n\n")));
    run = [];
  };
  for (const b of blocks) {
    if (b.type === "table") {
      flush();
      parts.push(tableMarkdown(tableFromBlock(b), { wrap: tableWrap }));
    } else if (b.type === "header") {
      flush();
      parts.push(`${"#".repeat(Number(b.level) || 1)} ${sectionText(b)}`);
    } else if (b.type === "divider") {
      flush();
      parts.push("---");
    } else if (b.type === "section" && !foreign && sectionText(b)) {
      run.push(sectionText(b));
    } else if (b.type === "context" && contextText(b)) {
      flush();
      parts.push(contextText(b));
    } else if (b.type === "rich_text") {
      parts.push(renderRichText([b]) ?? "");
    }
  }
  flush();
  return parts
    .filter((p) => strip(p))
    .map((p) => strip(p, "\n"))
    .join("\n\n");
}

/** An `image` block's `![alt](url)` line (an uploaded image's clean alt, before thrds' marker separator). */
function imageOf(b: Json): string | null {
  if (b.type !== "image") return null;
  const alt = str(b.alt_text).split("\u2063")[0]!;
  const url = str(b.image_url) || str(obj(b.slack_file).url) || str(obj(b.slack_file).id);
  return imageLine({ alt, url, bust: false });
}

/**
 * A message's body as Markdown, from whichever of its parts holds it, as `_message_markdown` picks: block by block
 * (tables, headers, dividers), its `section`s' mrkdwn (an app's post), Slack's `rich_text` parse of what was typed,
 * else `text`. `context` blocks' text follows its sections', and `image` blocks come last as `![alt](url)` lines.
 */
export function messageMarkdown(m: { text?: string | null; blocks?: Json[] | null }, tableWrap = true): string {
  const blocks = m.blocks ?? [];
  const images = blocks.map(imageOf).filter((l): l is string => l !== null);
  const sections = blocks.filter((b) => b.type === "section" && sectionText(b));
  let body: string;
  if (blockByBlock(blocks)) {
    body = markdownByBlock(blocks, tableWrap);
  } else if (sections.length === 1 || (sections.length > 0 && !blocks.some((b) => b.type === "rich_text"))) {
    body = markdownByBlock(blocks.filter((b) => b.type === "section" || b.type === "context"), tableWrap);
  } else {
    body = renderRichText(blocks) ?? toMarkdown(str(m.text));
    const context = blocks.map((b) => (b.type === "context" ? contextText(b) : "")).filter((t) => t !== "");
    if (context.length) body = [strip(body), ...context].filter((p) => p).join("\n\n");
  }
  body = strip(body);
  return images.length ? [...(body ? [body] : []), ...images].join("\n\n") : body;
}
