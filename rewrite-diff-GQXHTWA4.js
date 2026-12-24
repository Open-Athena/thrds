import {
  DEFAULTS,
  Differ,
  PROSE_KINDS,
  W,
  WS,
  emojize,
  eq,
  imageLine,
  inlineElements,
  lstrip,
  parseBlocks,
  rstrip,
  strip,
  tableMarkdown,
  truthy
} from "./chunk-IXPGJDJP.js";
import {
  ActionDiff,
  MergeAt
} from "./chunk-B5D6IAOI.js";

// src/plan-view/rewrite-diff.tsx
import { useMemo } from "react";

// src/versions/read.ts
var str = (v) => typeof v === "string" ? v : "";
var arr = (v) => Array.isArray(v) ? v : [];
var obj = (v) => typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
var FENCE_RE = /`{3,}/g;
var INFO_STRING_RE = new RegExp(`^[^${WS}]+$`, "u");
var SLACK_LINK_RE = /<((?:https?:\/\/|mailto:)[^>|]+)(?:\|([^>]+))?>/g;
var BOLD_RE = new RegExp(`(?<![*${W}])\\*([^${WS}*](?:[^*\\n]*[^${WS}*])?)\\*(?![*${W}])`, "gu");
var ITALIC_RE = new RegExp(`(?<![${W}])_([^${WS}_](?:[^_\\n]*[^${WS}_])?)_(?![${W}])`, "gu");
var STRIKE_RE = new RegExp(`(?<![~${W}])~([^${WS}~](?:[^~\\n]*[^${WS}~])?)~(?![~${W}])`, "gu");
var EMOJI_NAME_RE = new RegExp(
  `:([${W}\\-&.\u2019\u201D\u201C()!#*+,/\xAB\xBB\u0300\u0301\u0302\u0303\u0306\u0308\u030A\u0327\u064B\u064E\u064F\u0650\u0653\u0654\u3099\u30FB\u309A\u0655]+):`,
  "gu"
);
var VS_RE = /[\ufe0e\ufe0f]/g;
var slackAutolinked = (url, label) => !!label && (url === `http://${label}` || url === `mailto:${label}`);
function normalizeFences(text) {
  const fences = [...text.matchAll(FENCE_RE)];
  if (fences.length < 2) return text;
  const out = [];
  let prevEnd = 0;
  for (let i = 0; i + 1 < fences.length; i += 2) {
    const opener = fences[i];
    const closer = fences[i + 1];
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
var decodeEmoji = (text) => text.replace(EMOJI_NAME_RE, (m, name) => emojize(name.normalize("NFKC")) ?? m).replace(VS_RE, "");
var decodeEntities = (text) => text.replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
function toMarkdown(text) {
  let s = normalizeFences(text);
  s = s.replace(
    SLACK_LINK_RE,
    (_, url, label) => label === void 0 ? url : slackAutolinked(url, label) ? label : `[${label}](${url})`
  );
  s = s.replace(BOLD_RE, "**$1**").replace(ITALIC_RE, "*$1*").replace(STRIKE_RE, "~~$1~~");
  return decodeEmoji(decodeEntities(s));
}
var LIST_INDENT = "    ";
var BLOCK_LEVEL = /* @__PURE__ */ new Set(["rich_text_list", "rich_text_preformatted", "rich_text_quote"]);
var LAZY = /* @__PURE__ */ new Set(["rich_text_list", "rich_text_quote"]);
function emphasis(el) {
  const s = obj(el.style);
  return [truthy(s.bold), truthy(s.italic), truthy(s.strike)];
}
function wrap(text, [bold, italic, strike]) {
  if (!(bold || italic || strike) || !strip(text)) return text;
  let core = strip(text);
  const lead = text.slice(0, text.length - lstrip(text).length);
  const trail = text.slice(rstrip(text).length);
  if (strike) core = `~~${core}~~`;
  if (bold) core = `**${core}**`;
  if (italic) core = `*${core}*`;
  return lead + core + trail;
}
var code = (text, style) => truthy(obj(style).code) ? `\`${text}\`` : text;
function link(el) {
  const url = str(el.url);
  const text = el.text;
  if (!truthy(text) || truthy(el.truncated) || text === url) return url;
  return `[${code(str(text), el.style)}](${url})`;
}
function emoji(el) {
  if (truthy(el.name)) return `:${str(el.name)}:`;
  if (truthy(el.unicode)) return str(el.unicode).split("-").map((cp) => String.fromCodePoint(parseInt(cp, 16))).join("");
  return "";
}
function leaf(el) {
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
      return str(el.text);
  }
}
function unlink(elements) {
  const out = [];
  for (let el of elements) {
    if (el.type === "link" && slackAutolinked(str(el.url), el.text)) {
      el = { type: "text", text: el.text, ...truthy(el.style) ? { style: el.style } : {} };
    }
    const prev = out[out.length - 1];
    if (el.type === "text" && prev !== void 0 && prev.type === "text" && eq(truthy(prev.style) ? prev.style : {}, truthy(el.style) ? el.style : {})) {
      out[out.length - 1] = { ...prev, text: str(prev.text) + str(el.text) };
    } else {
      out.push(el);
    }
  }
  return out;
}
function section(el) {
  const els = unlink(arr(el.elements));
  const out = [];
  for (let i = 0; i < els.length; ) {
    const key = emphasis(els[i]);
    let j = i + 1;
    while (j < els.length && eq(emphasis(els[j]), key)) j++;
    out.push(wrap(els.slice(i, j).map(leaf).join(""), key));
    i = j;
  }
  return out.join("");
}
function preformatted(el) {
  const body = unlink(arr(el.elements)).map(leaf).join("");
  const lang = str(el.language);
  return body.endsWith("\n") ? `\`\`\`${lang}
${body}\`\`\`` : `\`\`\`${lang}
${body}
\`\`\``;
}
var quote = (el) => section(el).split("\n").map((line) => line ? `> ${line}` : ">").join("\n");
function unstrike(item) {
  const leaves = arr(item.elements);
  if (!leaves.length || !leaves.every((c) => truthy(obj(c.style).strike))) return item;
  const plain = leaves.map((c) => {
    const style = Object.fromEntries(Object.entries(obj(c.style)).filter(([k]) => k !== "strike"));
    return Object.fromEntries(Object.entries({ ...c, style }).filter(([k, v]) => k !== "style" || truthy(v)));
  });
  return { ...item, elements: plain };
}
function list(el) {
  const ordered = el.style === "ordered";
  const checklist = truthy(el.checklist);
  const pad = LIST_INDENT.repeat(Number(el.indent ?? 0));
  const offset = Number(el.offset ?? 0);
  return arr(el.elements).map((item, k) => {
    let marker = ordered ? `${k + offset + 1}. ` : "- ";
    if (checklist) {
      marker += truthy(item.checked) ? "[x] " : "[ ] ";
      if (truthy(item.checked)) item = unstrike(item);
    }
    return `${pad}${marker}${rstrip(section(item), " 	")}`;
  }).join("\n");
}
var RENDERERS = /* @__PURE__ */ new Map([
  ["rich_text_section", section],
  ["rich_text_preformatted", preformatted],
  ["rich_text_quote", quote],
  ["rich_text_list", list]
]);
function renderElements(elements) {
  const out = [];
  let prev = null;
  for (let n = 0; n < elements.length; n++) {
    const el = elements[n];
    const kind = str(el.type);
    if (BLOCK_LEVEL.has(kind) && out.length && !out[out.length - 1].endsWith("\n")) out.push("\n");
    let text = (RENDERERS.get(kind) ?? section)(el);
    if (prev !== null && LAZY.has(prev) && !BLOCK_LEVEL.has(kind)) {
      const stripped = lstrip(text, "\n");
      if (!stripped) {
        const following = n + 1 < elements.length ? str(elements[n + 1].type) : null;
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
function renderRichText(blocks) {
  for (const b of blocks ?? []) if (b.type === "rich_text") return renderElements(arr(b.elements));
  return null;
}
var LITERAL_RE = /([\\`*_~[<:])/g;
function literal(text) {
  const els = inlineElements(text);
  if (els.length === 0 || els.length === 1 && eq(els[0], { type: "text", text })) return text;
  return text.replace(LITERAL_RE, "\\$1");
}
function unbold(el) {
  if ("elements" in el) return { ...el, elements: arr(el.elements).map(unbold) };
  const style = obj(el.style);
  if (!truthy(el.style) || !truthy(style.bold)) return el;
  return { ...el, style: Object.fromEntries(Object.entries(style).filter(([k]) => k !== "bold")) };
}
function cellMarkdown(cell, header = false) {
  let md;
  if (cell.type === "raw_text") md = literal(strip(str(cell.text)));
  else if (cell.type === "rich_text") md = renderElements(header ? arr(cell.elements).map(unbold) : arr(cell.elements));
  else md = str(cell.text);
  return strip(md).replaceAll("\n", "<br>");
}
function tableFromBlock(block) {
  const rows = Array.isArray(block.rows) ? block.rows : [];
  const width = Math.max(0, ...rows.map((r) => r.length));
  const settings = (Array.isArray(block.column_settings) ? block.column_settings : []).map(obj);
  while (settings.length < width) settings.push({});
  return {
    table: true,
    rows: rows.map((row, i) => [...row.map((c) => cellMarkdown(c, i === 0)), ...Array(width - row.length).fill("")]),
    aligns: settings.slice(0, width).map((s) => s.align ?? null),
    wrap: settings.slice(0, width).map((s) => truthy(s.is_wrapped))
  };
}
var sectionText = (b) => str(obj(b.text).text);
function contextText(b) {
  return arr(b.elements).map((e) => e.type === "mrkdwn" ? toMarkdown(str(e.text)) : e.type === "plain_text" ? str(e.text) : "").filter((t) => t !== "").join(" ");
}
function blockByBlock(blocks) {
  const kinds = blocks.map((b) => b.type);
  const richTexts = kinds.filter((k) => k === "rich_text").length;
  return kinds.some((k) => k === "table" || k === "header" || k === "divider") || richTexts > 1 || richTexts > 0 && kinds.includes("section");
}
function markdownByBlock(blocks, tableWrap) {
  const foreign = blocks.some((b) => b.type === "rich_text");
  const parts = [];
  let run = [];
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
  return parts.filter((p) => strip(p)).map((p) => strip(p, "\n")).join("\n\n");
}
function imageOf(b) {
  if (b.type !== "image") return null;
  const alt = str(b.alt_text).split("\u2063")[0];
  const url = str(b.image_url) || str(obj(b.slack_file).url) || str(obj(b.slack_file).id);
  return imageLine({ alt, url, bust: false });
}
function messageMarkdown(m, tableWrap = true) {
  const blocks = m.blocks ?? [];
  const images = blocks.map(imageOf).filter((l) => l !== null);
  const sections = blocks.filter((b) => b.type === "section" && sectionText(b));
  let body;
  if (blockByBlock(blocks)) {
    body = markdownByBlock(blocks, tableWrap);
  } else if (sections.length === 1 || sections.length > 0 && !blocks.some((b) => b.type === "rich_text")) {
    body = markdownByBlock(blocks.filter((b) => b.type === "section" || b.type === "context"), tableWrap);
  } else {
    body = renderRichText(blocks) ?? toMarkdown(str(m.text));
    const context = blocks.map((b) => b.type === "context" ? contextText(b) : "").filter((t) => t !== "");
    if (context.length) body = [strip(body), ...context].filter((p) => p).join("\n\n");
  }
  body = strip(body);
  return images.length ? [...body ? [body] : [], ...images].join("\n\n") : body;
}

// src/versions/rewrite.ts
var SHORTCODE_RE = new RegExp(`(?<![${W}:]):([a-z0-9_+\\-]+):(?![${W}:])`, "gu");
function namedEmoji(els) {
  return els.flatMap((el) => {
    if (el.type !== "text" || el.style?.code) return [el];
    const s = el.text;
    const out = [];
    let pos = 0;
    for (const m of s.matchAll(SHORTCODE_RE)) {
      if (m.index > pos) out.push({ ...el, text: s.slice(pos, m.index) });
      out.push({ type: "emoji", name: m[1] });
      pos = m.index + m[0].length;
    }
    if (pos === 0) return [el];
    if (pos < s.length) out.push({ ...el, text: s.slice(pos) });
    return out;
  });
}
function rewriteMessage(c) {
  const md = messageMarkdown(c);
  const blocks = parseBlocks(md).map((b) => PROSE_KINDS.has(b.kind) ? { ...b, els: namedEmoji(b.els) } : b);
  return { md, blocks, sender: null, icon: null, ids: [] };
}
var differs = /* @__PURE__ */ new Map();
function differ(pair = DEFAULTS.pair) {
  let d = differs.get(pair);
  if (d === void 0) {
    d = new Differ({ ...DEFAULTS, pair, scores: true });
    differs.set(pair, d);
  }
  return d;
}
function rewriteDiff(a, pair = DEFAULTS.pair) {
  return differ(pair).messageDiff(a.old === null ? null : rewriteMessage(a.old), a.new === null ? null : rewriteMessage(a.new));
}

// src/plan-view/rewrite-diff.tsx
import { jsx } from "react/jsx-runtime";
function RewriteDiff({ action, view, merge, pair, emoji: emoji2 }) {
  const diff = useMemo(() => rewriteDiff(action, pair), [action, pair]);
  return /* @__PURE__ */ jsx(MergeAt.Provider, { value: merge, children: /* @__PURE__ */ jsx(ActionDiff, { diff, view, label: "", emoji: emoji2 }) });
}
export {
  RewriteDiff as default
};
//# sourceMappingURL=rewrite-diff-GQXHTWA4.js.map