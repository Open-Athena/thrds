import {
  DEFAULTS,
  Differ,
  W,
  WS,
  demojize,
  emojize,
  eq,
  expandTabs,
  imageBlock,
  inlineElements,
  isDict,
  isTable,
  len,
  messageKey,
  parseBlocks,
  repr,
  reprList,
  rstrip,
  split,
  splitTables,
  splitTrailingImages,
  str,
  strip,
  summary,
  tableMarkdown,
  tableToBlock,
  truthy
} from "./chunk-RXCV5JIM.js";

// src/versions/payload.ts
var { floor } = Math;
var SLACK_MESSAGE_LIMIT = 4e3;
var SLACK_SECTION_LIMIT = 3e3;
var SLACK_BLOCKS_LIMIT = 50;
var MD_EMOJI_IMG = /!\[:([a-z0-9_+-]+):\]\([^)]+\)/g;
var MD_LINK = /\[([^\]]+)\]\(([^)]+)\)/g;
var MD_BOLD = /\*\*([^*]+)\*\*/g;
var MD_ITALIC = new RegExp(`(?<![*${W}])\\*(?!\\*)([^*${WS}](?:[^*\\n]*[^*${WS}])?)\\*(?![*${W}])`, "gu");
var MD_STRIKE = new RegExp(`~~([^~${WS}](?:[^~\\n]*[^~${WS}])?)~~`, "gu");
function toSlack(text) {
  return text.replace(MD_EMOJI_IMG, ":$1:").replace(MD_LINK, "<$2|$1>").replace(MD_ITALIC, "_$1_").replace(MD_BOLD, "*$1*").replace(MD_STRIKE, "~$1~");
}
var ITEM_RE = new RegExp(`^([ \\t]*)(?:([-*+])|(\\p{Nd}{1,9})[.)])[ \\t]+([^${WS}][^\\n]*)$`, "u");
var FENCE_RE = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
var QUOTE_RE = /^ {0,3}> ?([^\n]*)$/;
function pyInt(digits) {
  let n = 0;
  for (const c of digits) {
    let cp = c.codePointAt(0);
    let k = 0;
    while (new RegExp("\\p{Nd}", "u").test(String.fromCodePoint(cp - 1))) {
      cp--;
      k++;
    }
    n = n * 10 + k % 10;
  }
  return n;
}
var indent = (s) => len(expandTabs(s, 4));
function closes(line, fence) {
  const m = FENCE_RE.exec(line);
  return m !== null && m[1][0] === fence[0] && m[1].length >= fence.length && !strip(strip(line), fence[0]);
}
function startsList(line, para) {
  const m = ITEM_RE.exec(line);
  if (m === null) return false;
  if (m[3] === void 0 || pyInt(m[3]) === 1) return true;
  return !para.length || !strip(para[para.length - 1]);
}
function listRun(lines, i) {
  const items = [];
  let stack = [];
  let topOrdered = false;
  while (i < lines.length) {
    const line = lines[i];
    const m = ITEM_RE.exec(line);
    if (m !== null) {
      const ind = indent(m[1]);
      if (!items.length && ind >= 2) {
        stack = [];
        for (let k = 0; k < ind - 1; k += 4) stack.push(k);
      }
      while (stack.length && ind < stack[stack.length - 1]) stack.pop();
      if (!stack.length || ind >= stack[stack.length - 1] + 2) stack.push(ind);
      items.push({ level: stack.length - 1, ordered: m[2] === void 0, number: m[3] === void 0 ? 1 : pyInt(m[3]), text: rstrip(m[4]) });
      if (stack.length === 1) topOrdered = m[2] === void 0;
      i++;
    } else if (!strip(line)) {
      let j = i;
      while (j < lines.length && !strip(lines[j])) j++;
      const nxt = j < lines.length ? ITEM_RE.exec(lines[j]) : null;
      if (nxt === null || indent(nxt[1]) < stack[0] + 2 && nxt[2] === void 0 !== topOrdered) break;
      i = j;
    } else if (FENCE_RE.test(line) || QUOTE_RE.test(line)) {
      break;
    } else {
      items[items.length - 1].text += "\n" + strip(line);
      i++;
    }
  }
  return [items, i];
}
function numbered(items) {
  const counts = /* @__PURE__ */ new Map();
  return items.map((it) => {
    for (const level of [...counts.keys()]) if (level > it.level) counts.delete(level);
    const prev = counts.get(it.level);
    const number = prev !== void 0 && prev[0] === it.ordered ? prev[1] : it.number;
    counts.set(it.level, [it.ordered, number + 1]);
    return { ...it, number };
  });
}
function listElements(items) {
  const out = [];
  let group = [];
  const flush = () => {
    if (!group.length) return;
    const { level, ordered } = group[0];
    const el = {
      type: "rich_text_list",
      style: ordered ? "ordered" : "bullet",
      elements: group.map((it) => ({ type: "rich_text_section", elements: inlineElements(it.text, false) }))
    };
    if (level) el.indent = level;
    if (ordered && group[0].number !== 1) el.offset = group[0].number - 1;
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
function tokens(md) {
  const lines = md.split("\n");
  const out = [];
  let para = [];
  const flush = () => {
    if (para.length) out.push(["para", para]);
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const m = FENCE_RE.exec(line);
    if (m !== null) {
      flush();
      const fence = m[1];
      const info = split(m[2]);
      let j = i + 1;
      while (j < lines.length && !closes(lines[j], fence)) j++;
      out.push(["pre", [info[0] ?? "", lines.slice(i + 1, j).join("\n")]]);
      i = j + 1;
    } else if (QUOTE_RE.test(line)) {
      flush();
      const quoted = [];
      let q;
      while (i < lines.length && (q = QUOTE_RE.exec(lines[i])) !== null) {
        quoted.push(q[1]);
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
var hasList = (md) => tokens(md).some(([kind]) => kind === "list");
function section(lines, prev, followed) {
  let lead = 0;
  while (lead < lines.length && !strip(lines[lead])) lead++;
  let trail = 0;
  while (trail < lines.length - lead && !strip(lines[lines.length - 1 - trail])) trail++;
  const core = lines.slice(lead, lines.length - trail);
  if (!core.length) return prev !== null && followed ? "\n\n" : null;
  let text = core.join("\n");
  if (prev === "rich_text_preformatted") text = (lead ? "\n\n" : "\n") + text;
  if (followed && trail) text += "\n\n";
  return text;
}
function richTextBlock(md) {
  const toks = tokens(md);
  const out = [];
  toks.forEach((tok, n) => {
    if (tok[0] === "list") out.push(...listElements(tok[1]));
    else if (tok[0] === "quote") {
      const leaves = inlineElements(tok[1].join("\n"), false);
      if (leaves.length) out.push({ type: "rich_text_quote", elements: leaves });
    } else if (tok[0] === "pre") {
      const [language, code] = tok[1];
      const el = { type: "rich_text_preformatted", elements: code ? [{ type: "text", text: code }] : [] };
      if (language) el.language = language;
      out.push(el);
    } else {
      const text = section(tok[1], out.length ? out[out.length - 1].type : null, n + 1 < toks.length);
      if (text !== null) out.push({ type: "rich_text_section", elements: inlineElements(text, false) });
    }
  });
  return { type: "rich_text", elements: out };
}
function lineChunks(para) {
  const out = [];
  for (const line of para.split("\n")) {
    if (len(line) > SLACK_SECTION_LIMIT) {
      throw new Error(`Message body has a line over Slack's ${SLACK_SECTION_LIMIT}-char section limit (${len(line)} chars)`);
    }
    if (out.length && len(out[out.length - 1]) + 1 + len(line) <= SLACK_SECTION_LIMIT) out[out.length - 1] += "\n" + line;
    else out.push(line);
  }
  return out;
}
function sectionBlocks(text) {
  const chunks = [];
  for (const para of text.split("\n\n")) {
    if (len(para) > SLACK_SECTION_LIMIT) chunks.push(...lineChunks(para));
    else if (chunks.length && len(chunks[chunks.length - 1]) + 2 + len(para) <= SLACK_SECTION_LIMIT) chunks[chunks.length - 1] += "\n\n" + para;
    else chunks.push(para);
  }
  return chunks.map((c) => ({ type: "section", text: { type: "mrkdwn", text: c } }));
}
var enc = new TextEncoder();
var storedBytes = (text) => enc.encode(text).length + 4 * (text.split("&").length - 1);
function fallbackText(wire) {
  if (storedBytes(wire) <= SLACK_MESSAGE_LIMIT) return wire;
  let room = SLACK_MESSAGE_LIMIT - storedBytes("\u2026");
  const chars = Array.from(wire);
  let end = 0;
  for (const c of chars) {
    room -= storedBytes(c);
    if (room < 0) break;
    end++;
  }
  const head = chars.slice(0, end).join("");
  const cut3 = head.lastIndexOf("\n");
  return cut3 > 0 ? head.slice(0, cut3) + "\n\u2026" : head + "\u2026";
}
var bustToken = () => String(floor(Date.now() / 1e3 / 60));
function messagePayload(content, opts = {}) {
  const { richLists = true, tableWrap = true, fileId = () => "" } = opts;
  const [body, images] = splitTrailingImages(content);
  const segments = splitTables(body);
  const tables = segments.some(isTable);
  const rich = richLists && segments.some((s) => !isTable(s) && hasList(s));
  const wire = toSlack(tables ? segments.map((s) => isTable(s) ? tableMarkdown(s, { comment: false }) : s).join("\n\n") : body);
  const data = { text: wire, unfurl_links: false, unfurl_media: false };
  const imageBlocks = () => {
    const token = opts.bust ?? bustToken();
    return images.map((ref) => imageBlock(ref, token, fileId));
  };
  if (tables || rich) {
    const blocks = [];
    let n = 0;
    for (const seg of segments) {
      if (isTable(seg)) blocks.push(tableToBlock(seg, { wrap: tableWrap, name: `Table ${++n}` }));
      else if (rich) blocks.push(richTextBlock(seg));
      else blocks.push(...sectionBlocks(toSlack(seg)));
    }
    blocks.push(...imageBlocks());
    if (blocks.length > SLACK_BLOCKS_LIMIT) throw new Error(`Message has ${blocks.length} blocks, over Slack's ${SLACK_BLOCKS_LIMIT}`);
    data.blocks = blocks;
    data.text = fallbackText(wire);
  } else if (images.length || len(wire) > SLACK_MESSAGE_LIMIT) {
    if (!strip(wire)) throw new Error("Message is only image lines; Slack needs body text alongside image blocks \u2014 add at least one line");
    const blocks = [...sectionBlocks(wire), ...imageBlocks()];
    data.blocks = blocks;
    data.text = fallbackText(wire);
    if (blocks.length > SLACK_BLOCKS_LIMIT) throw new Error(`Message has ${blocks.length} blocks, over Slack's ${SLACK_BLOCKS_LIMIT}`);
  }
  return data;
}

// src/versions/reactions.ts
var LINE = /^[ \t]*<!--[ \t]*reactions:([^\n]*?)-->[ \t]*$/;
var NAME = /^[a-z0-9_+'-]+(?:::skin-tone-[2-6])?$/;
function name(token) {
  let t = strip(token, ":");
  if (!NAME.test(t)) {
    const alias = demojize(token);
    if (alias !== void 0) t = alias;
  }
  if (!NAME.test(t)) throw new Error(`reactions: ${JSON.stringify(token)} is not an emoji or a Slack emoji name`);
  return t;
}
var isReactionsLine = (line) => LINE.test(line);
function splitReactions(content) {
  const lines = rstrip(content).split("\n");
  const m = LINE.exec(lines[lines.length - 1]);
  if (m === null) return [content, null];
  const names = split(m[1]).map(name);
  return [rstrip(lines.slice(0, -1).join("\n")), names];
}

// src/versions/api.ts
var EMOJI_NAME = /:([a-z0-9_+'-]+):/g;
function emojiNames(o, into) {
  if (Array.isArray(o)) for (const v of o) emojiNames(v, into);
  else if (o !== null && typeof o === "object") {
    const d = o;
    if (d.type === "emoji" && typeof d.name === "string") into.add(d.name);
    for (const v of Object.values(d)) emojiNames(v, into);
  } else if (typeof o === "string") for (const m of o.matchAll(EMOJI_NAME)) into.add(m[1]);
  return into;
}
function reactionsOf(md) {
  try {
    const [body, names] = splitReactions(md);
    return [body, names ?? []];
  } catch {
    return [md, []];
  }
}
function messagesJson(session, sha, opts = {}) {
  const snap = session.snapshot(sha);
  const platform = session.state(sha).platform ?? null;
  const slack = platform === "slack";
  const names = /* @__PURE__ */ new Set();
  const threads = snap.threads.map((t) => {
    const messages2 = t.messages.map((m) => {
      const [body, reactions] = reactionsOf(m.md);
      const payload = slack && t.error === null ? messagePayload(body) : null;
      emojiNames(payload, names);
      for (const r of reactions) names.add(r.split("::")[0]);
      return { md: m.md, sender: m.sender, icon: m.icon, ids: [...m.ids], reactions, payload };
    });
    return { slug: t.slug, file: t.file, state: t.state, target: t.target, messages: messages2 };
  });
  const unicode = {};
  for (const n of [...names].filter((n2) => !Object.hasOwn(snap.emoji, n2)).sort()) {
    const c = emojize(n);
    if (c !== void 0) unicode[n] = c;
  }
  return { sha, platform, me: opts.me ?? null, emoji: { ...snap.emoji }, unicode, threads };
}
var ACTION_ORDER = ["delete", "skip", "edit", "post", "react"];
function planJson(session, plan, opts = {}) {
  const names = /* @__PURE__ */ new Set();
  const side = (md, ts) => {
    if (md === null) return null;
    const [body, reactions] = reactionsOf(md);
    const payload = messagePayload(body);
    emojiNames(payload, names);
    for (const r of reactions) names.add(r.split("::")[0]);
    return { md, sender: null, icon: null, ids: ts === null ? [] : [`${plan.remote}:${ts}`], reactions, payload };
  };
  const msg = (md) => md === null ? null : { md, blocks: parseBlocks(md), sender: null, icon: null, ids: [] };
  const threads = plan.threads.map((t) => ({
    ...t,
    actions: [...t.actions].sort((x, y) => x.index - y.index || ACTION_ORDER.indexOf(x.type) - ACTION_ORDER.indexOf(y.type)).map((x) => {
      const before = x.type === "skip" ? x.content : x.prior;
      return {
        ...x,
        a: side(before, x.ts),
        b: side(x.content, x.ts),
        diff: x.type === "react" ? null : session.differ.messageDiff(msg(before), msg(x.content))
      };
    })
  }));
  let custom = {};
  if (plan.revision !== null && session.revisions().some((r) => r.sha === plan.revision)) custom = { ...session.snapshot(plan.revision).emoji };
  const unicode = {};
  for (const n of [...names].filter((n2) => !Object.hasOwn(custom, n2)).sort()) {
    const c = emojize(n);
    if (c !== void 0) unicode[n] = c;
  }
  return { ...plan, threads, me: opts.me ?? null, emoji: custom, unicode };
}
var revisionsJson = (session) => ({ revisions: session.timeline(), users: session.userNames(), gist: session.gistRemote(), sync: session.sync() });
var diffJson = (session, a, b, ws = false) => session.diff(a || null, b, ws);
var linesJson = (session, a, b) => ({ files: session.lines(a || null, b) });

// src/versions/changes.ts
var SNIPPET_CHARS = 60;
var CONTEXT_CHARS = 20;
var squash = (s) => s.replace(/\s+/g, " ");
var plainWith = (users) => (el) => {
  switch (el.type) {
    case "text":
      return el.text;
    case "link":
      return el.text || el.url;
    case "emoji":
      return `:${el.name}:`;
    case "user":
      return `@${users[el.user_id] ?? el.user_id}`;
    case "usergroup":
      return `@${el.usergroup_id}`;
    case "channel":
      return `#${el.channel_id}`;
    case "broadcast":
      return `@${el.range}`;
    default:
      return typeof el.text === "string" ? el.text : "";
  }
};
function cut(text) {
  const s = squash(text).trim();
  if (s.length <= SNIPPET_CHARS) return [s, false];
  const at2 = s.lastIndexOf(" ", SNIPPET_CHARS);
  return [s.slice(0, at2 > SNIPPET_CHARS / 2 ? at2 : SNIPPET_CHARS).trimEnd(), true];
}
function context(text, end) {
  const s = squash(text);
  if (s.trim().length <= CONTEXT_CHARS) return end ? s.trimStart() : s.trimEnd();
  if (end) {
    const at3 = s.indexOf(" ", s.length - CONTEXT_CHARS);
    return "\u2026" + s.slice(at3 < 0 ? s.length - CONTEXT_CHARS : at3);
  }
  const at2 = s.lastIndexOf(" ", CONTEXT_CHARS);
  return s.slice(0, at2 < 0 ? CONTEXT_CHARS : at2) + "\u2026";
}
function snippet(op, text, more, before = "") {
  const [t, cutOff] = cut(text);
  return t === "" ? null : { op, before, text: t, after: more || cutOff ? "\u2026" : "" };
}
function segsRun(segs, plain) {
  for (const op of ["ins", "del"]) {
    const i = segs.findIndex((s) => s.op === op);
    if (i < 0) continue;
    let j = i;
    while (j < segs.length && segs[j].op === op) j++;
    const raw = squash(segs.slice(i, j).map(plain).join(""));
    const [text, cutOff] = cut(raw);
    if (text === "") continue;
    const side = (xs) => xs.filter((s) => s.op === "eq" || s.op === op).map(plain).join("");
    let before = context(side(segs.slice(0, i)), true);
    let after = cutOff ? "\u2026" : context(side(segs.slice(j)), false);
    if (raw.startsWith(" ") && before !== "" && !before.endsWith(" ")) before += " ";
    if (raw.endsWith(" ") && after !== "" && after !== "\u2026" && !after.startsWith(" ")) after = " " + after;
    return { op, before, text, after };
  }
  return null;
}
function blockRun(blk, plain) {
  const whole = blk.op === "ins" || blk.op === "del" ? blk.op : null;
  if (blk.segs !== void 0) return segsRun(blk.words ?? blk.segs, plain);
  if (blk.lines !== void 0) {
    const lines = blk.lines;
    const line = lines.find((l) => l.op === "ins") ?? lines.find((l) => l.op === "del");
    return line === void 0 ? null : snippet(line.op, line.text, lines.length > 1);
  }
  if (blk.table !== void 0) {
    const row = blk.table.rows.find((r) => r.op !== "same");
    if (row === void 0) return null;
    const text = row.cells.map((c) => c.segs.filter((s) => s.op !== (row.op === "del" ? "ins" : "del")).map(plain).join("")).join(" | ");
    return snippet(row.op === "del" ? "del" : "ins", text, true, "\u2026");
  }
  if (blk.kind === "image") {
    const side = blk.b ?? blk.a;
    return snippet(blk.b === null ? "del" : "ins", side.alt || side.url, false);
  }
  return whole === null ? null : snippet(whole, String(blk.md ?? ""), false);
}
function messageRun(m, plain) {
  const blocks = m.blocks;
  let removed = null;
  for (const [i, blk] of blocks.entries()) {
    if (blk.op === "same") continue;
    const s = blockRun(blk, plain);
    if (s === null) continue;
    if (m.op !== "edit") return { ...s, after: s.after || (i < blocks.length - 1 ? "\u2026" : "") };
    if (s.op === "ins") return s;
    removed ??= s;
  }
  return removed;
}
function changesOf(d, users = {}) {
  const out = { messages: [], added: [], removed: [], renamed: [], reordered: [], snippet: null, bookkeeping: false };
  const plain = plainWith(users);
  const first = (m) => {
    if (out.snippet?.op === "ins") return;
    const s = messageRun(m, plain);
    if (s !== null && (out.snippet === null || s.op === "ins")) out.snippet = s;
  };
  for (const t of d.threads) {
    const ms = t.messages;
    if (t.op === "ins" || t.op === "del") {
      if (t.op === "ins") out.added.push({ slug: t.slug, messages: ms.length });
      else out.removed.push(t.slug);
      if (ms.length) first(ms[0]);
      continue;
    }
    for (const e of t.events) {
      if (e.type === "rename") out.renamed.push({ from: e.from, to: e.to });
      else if (e.type === "renumber") out.reordered.push(t.slug);
    }
    const wholly = /* @__PURE__ */ new Map();
    for (const m of ms) {
      const key = m.op === "ins" ? "movedFrom" : m.op === "del" ? "movedTo" : null;
      const moved = key !== null && m.blocks.every((b) => b[key] !== void 0 && b.words === void 0);
      const others = moved ? [...new Set(m.blocks.map((b) => b[key]))] : [];
      if (others.length === 1) wholly.set(m, { op: m.op === "ins" ? "split" : "merged", other: others[0] });
    }
    const partners = new Set([...wholly.values()].map((w) => w.other));
    const onlyMoves = (m, index) => m.op === "edit" && !Array.isArray(m.sender) && partners.has(index) && m.blocks.every((b) => b.op === "same" || (b.movedTo ?? b.movedFrom) !== void 0 && b.words === void 0);
    const changed2 = [];
    for (const m of ms) {
      const index = m.b ?? m.a;
      const op = m.op === "same" ? m.moved ? "moved" : null : m.op;
      if (op === null || onlyMoves(m, index)) continue;
      const w = wholly.get(m);
      changed2.push(w === void 0 ? { slug: t.slug, index, op, m } : { slug: t.slug, index, op: w.op, other: w.other, m });
    }
    for (const [i, c] of changed2.entries()) {
      const pair = changed2.find((o, j) => j !== i && o.index === c.index && (c.op === "del" && o.op === "ins" || c.op === "ins" && o.op === "del"));
      if (pair !== void 0 && c.op === "del") continue;
      out.messages.push({ slug: c.slug, index: c.index, op: pair === void 0 ? c.op : "rewrite", ...c.other === void 0 ? {} : { other: c.other } });
      if (c.op !== "moved" && c.op !== "split" && c.op !== "merged") first(c.m);
    }
  }
  out.bookkeeping = !out.messages.length && !out.added.length && !out.removed.length && !out.renamed.length && !out.reordered.length;
  return out;
}

// src/versions/md.ts
var emptyFrontmatter = (senders = {}) => ({
  channel: null,
  thread_ts: null,
  session_id: null,
  op_sender: null,
  senders
});
var HEADER_RE = /^===(?:[ \t]+([a-zA-Z0-9_-]+))?[ \t]*$/;
var REPLY_RE = /^\+\+\+(?:[ \t]+(?:@([a-zA-Z0-9._-]+)|as[ \t]+([a-zA-Z0-9_-]+)))?[ \t]*$/;
var REPLY_DELIM_RE = /^\+\+\+([ \t][^\n]*)?$/;
var SENDER_KEY_RE = /^sender\.([a-zA-Z0-9_-]+)\.(name|avatar)$/;
var EMOJI_RE = /^:[a-zA-Z0-9_+-]+:$/;
var KNOWN_KEYS = ["channel", "thread_ts", "session_id", "op_sender"];
var header = (line) => {
  const m = HEADER_RE.exec(line);
  return m === null ? [false, null] : [true, m[1] ?? null];
};
function frontmatterBody(body) {
  const scalars = {};
  const senderFields = {};
  body.split("\n").forEach((line, i) => {
    const stripped = strip(line);
    if (!stripped || stripped.startsWith("#")) return;
    if (!stripped.includes(":")) throw new Error(`Malformed frontmatter line ${i}: ${repr(line)}`);
    const at2 = stripped.indexOf(":");
    const k = strip(stripped.slice(0, at2));
    const v = strip(stripped.slice(at2 + 1));
    const sm = SENDER_KEY_RE.exec(k);
    if (sm) (senderFields[sm[1]] ??= {})[sm[2]] = v;
    else scalars[k] = v;
  });
  const unknown = Object.keys(scalars).filter((k) => !KNOWN_KEYS.includes(k));
  if (unknown.length) throw new Error(`Unknown frontmatter keys: ${reprList(unknown.sort())}`);
  const senders = {};
  for (const [name2, fields] of Object.entries(senderFields)) {
    const avatar = fields.avatar;
    senders[name2] = {
      name: fields.name ?? null,
      icon_url: avatar !== void 0 && !EMOJI_RE.test(avatar) ? avatar : null,
      icon_emoji: avatar !== void 0 && EMOJI_RE.test(avatar) ? avatar : null
    };
  }
  return { ...emptyFrontmatter(senders), ...scalars };
}
function validateSenderRefs(threads, fm, opSender) {
  const refs = [];
  if (opSender && fm.op_sender !== null) refs.push(fm.op_sender);
  for (const t of threads) for (const m of t.messages) if (m.sender !== null) refs.push(m.sender);
  const undefinedRefs = [...new Set(refs.filter((r) => !Object.hasOwn(fm.senders, r)))].sort();
  if (undefinedRefs.length) {
    throw new Error(
      `Undefined sender ref(s): ${reprList(undefinedRefs)}; declare via \`sender.<name>.name\` / \`sender.<name>.avatar\` frontmatter keys`
    );
  }
}
function leadingFrontmatter(lines) {
  if (lines.length && strip(lines[0]) === "---") {
    let end = -1;
    for (let j = 1; j < lines.length; j++) {
      if (strip(lines[j]) === "---") {
        end = j;
        break;
      }
    }
    if (end < 0) throw new Error("Frontmatter opened with `---` but no closing delimiter found");
    return [frontmatterBody(lines.slice(1, end).join("\n")), end + 1];
  }
  return [emptyFrontmatter(), 0];
}
function splitMessages(lines, label) {
  let current = [];
  let author = null;
  let sender = null;
  const messages2 = [];
  for (const line of lines) {
    if (REPLY_DELIM_RE.test(line)) {
      const m = REPLY_RE.exec(line);
      if (m === null) {
        throw new Error(
          `Thread ${repr(label)}: malformed reply delimiter ${repr(line)} \u2014 use \`+++\`, \`+++ @author\` (foreign), or \`+++ as <sender>\` (custom sender)`
        );
      }
      messages2.push({ content: strip(current.join("\n")), author, sender });
      current = [];
      author = m[1] ?? null;
      sender = m[2] ?? null;
      continue;
    }
    current.push(line);
  }
  messages2.push({ content: strip(current.join("\n")), author, sender });
  if (!messages2[0].content) throw new Error(`Thread ${repr(label)}: OP (first message) is empty`);
  messages2.slice(1).forEach((m, j) => {
    if (!m.content) throw new Error(`Thread ${repr(label)}: reply ${j + 1} is empty`);
  });
  return messages2;
}
function parseDoc(text) {
  const lines = text.split("\n");
  const [frontmatter, start] = leadingFrontmatter(lines);
  let i = start;
  while (i < lines.length && !strip(lines[i])) i++;
  const preambleLines = [];
  while (i < lines.length && !header(lines[i])[0]) preambleLines.push(lines[i++]);
  const preamble = strip(preambleLines.join("\n")) || null;
  const threads = [];
  const seen = /* @__PURE__ */ new Set();
  while (i < lines.length) {
    const [isHeader, slug] = header(lines[i]);
    if (!isHeader) throw new Error(`Expected \`===\` thread header at line ${i}, got: ${repr(lines[i])}`);
    if (slug !== null) {
      if (seen.has(slug)) throw new Error(`Duplicate thread slug: ${repr(slug)}`);
      seen.add(slug);
    }
    i++;
    const from = i;
    while (i < lines.length && !header(lines[i])[0]) i++;
    threads.push({ messages: splitMessages(lines.slice(from, i), slug), slug });
  }
  if (frontmatter.op_sender !== null) {
    throw new Error(
      "`op_sender` is only supported in per-thread files, not multi-thread docs (which OP would it name?); annotate replies with `+++ as <sender>` instead"
    );
  }
  validateSenderRefs(threads, frontmatter, false);
  return { doc: { threads, preamble }, frontmatter };
}
function parseThread(text, slug = null) {
  const lines = text.split("\n");
  const [frontmatter, start] = leadingFrontmatter(lines);
  let i = start;
  while (i < lines.length && !strip(lines[i])) i++;
  const body = lines.slice(i);
  body.forEach((line, n) => {
    if (header(line)[0]) {
      throw new Error(
        `Thread ${repr(slug)}: unexpected \`===\` at line ${i + n}: one file is one thread; \`===\` (multi-thread-per-file) was retired \u2014 split into \`NN-slug.md\` files via \`thrds slack migrate\``
      );
    }
  });
  const thread = { messages: splitMessages(body, slug), slug };
  validateSenderRefs([thread], frontmatter, true);
  return { thread, frontmatter };
}
function renderFrontmatter(fm) {
  if (fm === null) return [];
  const lines = KNOWN_KEYS.filter((k) => fm[k] !== null).map((k) => `${k}: ${fm[k]}`);
  for (const name2 of Object.keys(fm.senders).sort()) {
    const p = fm.senders[name2];
    if (p.name !== null) lines.push(`sender.${name2}.name: ${p.name}`);
    const avatar = p.icon_url !== null ? p.icon_url : p.icon_emoji;
    if (avatar !== null) lines.push(`sender.${name2}.avatar: ${avatar}`);
  }
  return lines.length ? [`---
${lines.join("\n")}
---`] : [];
}
var replyDelim = (m) => m.author ? `+++ @${m.author}` : m.sender ? `+++ as ${m.sender}` : "+++";
function serializeThread(thread, fm = null) {
  const parts = renderFrontmatter(fm);
  thread.messages.forEach((m, i) => {
    if (i > 0) parts.push(replyDelim(m));
    else if (m.author !== null || m.sender !== null) {
      throw new Error(
        `Thread ${repr(thread.slug)}: OP author/sender must be None (top-level = ours; OP sender lives in frontmatter \`op_sender\`), got author=${repr(m.author)} sender=${repr(m.sender)}`
      );
    }
    parts.push(strip(m.content));
  });
  return parts.join("\n\n") + "\n";
}

// src/versions/edit.ts
var EditError = class extends Error {
};
function cut2(text) {
  const lines = text.split("\n");
  const [fm, start] = leadingFrontmatter(lines);
  const parts = [{ delim: null, lines: [] }];
  for (const line of lines.slice(start)) {
    if (REPLY_DELIM_RE.test(line)) parts.push({ delim: line, lines: [] });
    else parts[parts.length - 1].lines.push(line);
  }
  return { head: lines.slice(0, start), parts, opSender: fm.op_sender };
}
var join = (c) => [...c.head, ...c.parts.flatMap((p) => p.delim === null ? p.lines : [p.delim, ...p.lines])].join("\n");
var blank = (line) => strip(line) === "";
function spans(p) {
  let s = 0;
  while (s < p.lines.length && blank(p.lines[s])) s++;
  let e = p.lines.length;
  while (e > s && blank(p.lines[e - 1])) e--;
  return [p.lines.slice(0, s), p.lines.slice(s, e), p.lines.slice(e)];
}
var bodyOf = (p) => strip(p.lines.join("\n"));
function bodyLines(body, what) {
  const b = strip(body);
  if (!b) throw new EditError(`${what} would be empty`);
  return b.split("\n");
}
function popReactions(lines) {
  const last = lines[lines.length - 1];
  if (last === void 0 || !isReactionsLine(last)) return [lines, null];
  let end = lines.length - 1;
  while (end > 0 && blank(lines[end - 1])) end--;
  return [lines.slice(0, end), last];
}
function who(delim) {
  const m = REPLY_RE.exec(delim);
  if (m === null) throw new EditError(`malformed reply delimiter ${JSON.stringify(delim)}`);
  return [m[1] ?? null, m[2] ?? null];
}
var foreign = (p) => p.delim !== null && who(p.delim)[0] !== null;
var opDelim = (c) => c.opSender === null ? "+++" : `+++ as ${c.opSender}`;
function canLead(c, p) {
  if (p.delim === null) return true;
  const [author, sender] = who(p.delim);
  return author === null && sender === c.opSender;
}
function at(c, i) {
  const p = c.parts[i];
  if (p === void 0) throw new EditError(`no message [${i}]`);
  return p;
}
function own(p, i) {
  if (foreign(p)) throw new EditError(`[${i}] is ${who(p.delim)[0]}'s reply, not yours to change`);
  return p;
}
function withCore(p, core, trail) {
  const [lead, , after] = spans(p);
  return { delim: p.delim, lines: [...lead, ...core, ...trail ?? after] };
}
function insertAfter(c, i, delim, core) {
  const p = c.parts[i];
  const [, pCore, trail] = spans(p);
  c.parts.splice(i, 1, withCore(p, pCore, [""]), { delim, lines: ["", ...core, ...trail] });
}
function swap(c, i, j) {
  const [p, q] = [c.parts[i], c.parts[j]];
  if (i === 0 && !canLead(c, q)) throw new EditError(`[${j}] can't be the OP: the OP is from ${c.opSender ?? "your default sender"}`);
  const [, pCore] = spans(p);
  const [, qCore] = spans(q);
  c.parts[i] = { ...withCore(p, qCore), delim: i === 0 ? null : q.delim };
  c.parts[j] = { ...withCore(q, pCore), delim: i === 0 ? opDelim(c) : p.delim };
}
function applyEdit(text, e) {
  const c = cut2(text);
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
      insertAfter(c, i, i === 0 ? opDelim(c) : p.delim, rest);
      break;
    }
    case "join": {
      const q = own(at(c, i + 1), i + 1);
      own(p, i);
      const [pCore, reactions] = popReactions(spans(p)[1]);
      const [qCore] = popReactions(spans(q)[1]);
      c.parts.splice(i, 2, withCore(p, [...pCore, "", ...qCore, ...reactions === null ? [] : ["", reactions]], spans(q)[2]));
      break;
    }
    case "insert":
      insertAfter(c, i, "+++", bodyLines(e.body, "a new reply"));
      break;
    case "delete":
      own(p, i);
      if (c.parts.length === 1) throw new EditError("a thread's only message can't be deleted");
      if (i === 0) {
        const q = c.parts[1];
        if (!canLead(c, q)) throw new EditError(`deleting the OP makes [1] the OP, but it's from another sender`);
        c.parts.splice(0, 2, { delim: null, lines: [...spans(p)[0], ...spans(q)[1], ...spans(q)[2]] });
      } else {
        const prev = c.parts[i - 1];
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
var messageBodies = (text) => cut2(text).parts.map(bodyOf);
function editOps(text) {
  const c = cut2(text);
  const n = c.parts.length;
  const mine = c.parts.map((p) => !foreign(p));
  const lead = c.parts.map((p) => canLead(c, p));
  return c.parts.map((_, i) => ({
    edit: mine[i],
    join: i + 1 < n && mine[i] && mine[i + 1],
    delete: mine[i] && n > 1 && (i > 0 || lead[1]),
    up: i > 0 && mine[i] && mine[i - 1] && (i > 1 || lead[i]),
    down: i + 1 < n && mine[i] && mine[i + 1] && (i > 0 || lead[1])
  }));
}

// src/versions/renames.ts
var MAX_SCORE = 6e4;
var MIN_SCORE = 3e4;
var HASHBASE = 107927;
var CANDIDATES = 4;
var enc2 = new TextEncoder();
function isBinary(text) {
  return enc2.encode(text.slice(0, 8e3)).subarray(0, 8e3).includes(0);
}
function spans2(bytes, text) {
  const out = /* @__PURE__ */ new Map();
  let n = 0;
  let a1 = 0;
  let a2 = 0;
  const add = () => {
    const h = (a1 + (Math.imul(a2, 97) >>> 0) >>> 0) % HASHBASE;
    out.set(h, (out.get(h) ?? 0) + n);
  };
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    const old1 = a1;
    if (text && c === 13 && i + 1 < bytes.length && bytes[i + 1] === 10) continue;
    a1 = (a1 << 7 ^ a2 >>> 25) >>> 0;
    a2 = (a2 << 7 ^ old1 >>> 25) >>> 0;
    a1 = a1 + c >>> 0;
    if (++n < 64 && c !== 10) continue;
    add();
    n = 0;
    a1 = a2 = 0;
  }
  if (n > 0) add();
  return out;
}
function score(src, dst) {
  const max2 = Math.max(src.bytes.length, dst.bytes.length);
  const min2 = Math.min(src.bytes.length, dst.bytes.length);
  if (max2 * (MAX_SCORE - MIN_SCORE) < (max2 - min2) * MAX_SCORE) return 0;
  src.spans ??= spans2(src.bytes, !src.binary);
  dst.spans ??= spans2(dst.bytes, !dst.binary);
  let copied = 0;
  for (const [h, n] of src.spans) copied += Math.min(n, dst.spans.get(h) ?? 0);
  return dst.bytes.length ? Math.floor(copied * MAX_SCORE / max2) : 0;
}
function byName(x, y) {
  const a = enc2.encode(x);
  const b = enc2.encode(y);
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}
function detectRenames(a, b, blob) {
  const gone = Object.keys(a).filter((n) => !Object.hasOwn(b, n)).sort(byName);
  const added = Object.keys(b).filter((n) => !Object.hasOwn(a, n)).sort(byName);
  const out = [];
  const usedA = /* @__PURE__ */ new Set();
  const usedB = /* @__PURE__ */ new Set();
  for (const nb of added) {
    const na = gone.find((n) => !usedA.has(n) && a[n] === b[nb]);
    if (na !== void 0) {
      out.push({ from: na, to: nb, similarity: 100 });
      usedA.add(na);
      usedB.add(nb);
    }
  }
  const contents = /* @__PURE__ */ new Map();
  const content = (id) => {
    let c = contents.get(id);
    if (c === void 0) {
      const text = blob(id);
      contents.set(id, c = { bytes: enc2.encode(text), binary: isBinary(text) });
    }
    return c;
  };
  const scored = [];
  for (const nb of added) {
    if (usedB.has(nb)) continue;
    const best = [];
    for (const na of gone) {
      if (usedA.has(na)) continue;
      const s = score(content(a[na]), content(b[nb]));
      if (s >= MIN_SCORE) best.push([s, na, nb]);
    }
    best.sort((x, y) => y[0] - x[0]);
    scored.push(...best.slice(0, CANDIDATES));
  }
  scored.sort((x, y) => y[0] - x[0] || byName(x[2], y[2]) || byName(x[1], y[1]));
  for (const [s, na, nb] of scored) {
    if (usedA.has(na) || usedB.has(nb)) continue;
    out.push({ from: na, to: nb, similarity: Math.floor(s * 100 / MAX_SCORE) });
    usedA.add(na);
    usedB.add(nb);
  }
  return out.sort((x, y) => byName(x.to, y.to));
}

// src/versions/lines.ts
var { max, min } = Math;
var CONTEXT = 3;
var MAX_INDENT = 200;
var MAX_BLANKS = 20;
var LINE_MAX = Number.MAX_SAFE_INTEGER;
var SIMSCAN_WINDOW = 100;
var KPDIS_RUN = 4;
var MAX_EQLIMIT = 1024;
var INDENT_HEURISTIC_MAX_SLIDING = 100;
var records = (text) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
var bogosqrt = (n) => {
  let i = 1;
  for (; n > 0; n >>= 2) i <<= 1;
  return i;
};
function cleanMmatch(dis, i, s, e) {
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
function split2(ha1, off1, lim1, ha2, off2, lim2, kvdf, kvdb, o) {
  const dmin = off1 - lim2;
  const dmax = lim1 - off2;
  const fmid = off1 - off2;
  const bmid = lim1 - lim2;
  const odd = fmid - bmid & 1;
  let fmin = fmid;
  let fmax = fmid;
  let bmin = bmid;
  let bmax = bmid;
  kvdf[fmid + o] = off1;
  kvdb[bmid + o] = lim1;
  for (; ; ) {
    if (fmin > dmin) kvdf[--fmin - 1 + o] = -1;
    else ++fmin;
    if (fmax < dmax) kvdf[++fmax + 1 + o] = -1;
    else --fmax;
    for (let d = fmax; d >= fmin; d -= 2) {
      let i1 = kvdf[d - 1 + o] >= kvdf[d + 1 + o] ? kvdf[d - 1 + o] + 1 : kvdf[d + 1 + o];
      let i2 = i1 - d;
      while (i1 < lim1 && i2 < lim2 && ha1[i1] === ha2[i2]) {
        i1++;
        i2++;
      }
      kvdf[d + o] = i1;
      if (odd && bmin <= d && d <= bmax && kvdb[d + o] <= i1) return [i1, i2];
    }
    if (bmin > dmin) kvdb[--bmin - 1 + o] = LINE_MAX;
    else ++bmin;
    if (bmax < dmax) kvdb[++bmax + 1 + o] = LINE_MAX;
    else --bmax;
    for (let d = bmax; d >= bmin; d -= 2) {
      let i1 = kvdb[d - 1 + o] < kvdb[d + 1 + o] ? kvdb[d - 1 + o] : kvdb[d + 1 + o] - 1;
      let i2 = i1 - d;
      while (i1 > off1 && i2 > off2 && ha1[i1 - 1] === ha2[i2 - 1]) {
        i1--;
        i2--;
      }
      kvdb[d + o] = i1;
      if (!odd && fmin <= d && d <= fmax && i1 <= kvdf[d + o]) return [i1, i2];
    }
  }
}
function diff(f1, f2) {
  const n1 = f1.n;
  const n2 = f2.n;
  const len1 = /* @__PURE__ */ new Map();
  const len2 = /* @__PURE__ */ new Map();
  for (const h of f1.ha) len1.set(h, (len1.get(h) ?? 0) + 1);
  for (const h of f2.ha) len2.set(h, (len2.get(h) ?? 0) + 1);
  const lim = min(n1, n2);
  let start = 0;
  while (start < lim && f1.ha[start] === f2.ha[start]) start++;
  let tail = 0;
  while (tail < lim - start && f1.ha[n1 - 1 - tail] === f2.ha[n2 - 1 - tail]) tail++;
  const reduce = (f, other) => {
    const end = f.n - tail - 1;
    const mlim = min(bogosqrt(f.n), MAX_EQLIMIT);
    const dis = new Uint8Array(f.n + 1);
    for (let i = start; i <= end; i++) {
      const nm = other.get(f.ha[i]) ?? 0;
      dis[i] = nm === 0 ? 0 : nm >= mlim ? 2 : 1;
    }
    const rindex = [];
    const ha = [];
    for (let i = start; i <= end; i++) {
      if (dis[i] === 1 || dis[i] === 2 && !cleanMmatch(dis, i, start, end)) {
        rindex.push(i);
        ha.push(f.ha[i]);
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
  const stack = [[0, ha1.length, 0, ha2.length]];
  while (stack.length) {
    let [off1, lim1, off2, lim2] = stack.pop();
    while (off1 < lim1 && off2 < lim2 && ha1[off1] === ha2[off2]) {
      off1++;
      off2++;
    }
    while (off1 < lim1 && off2 < lim2 && ha1[lim1 - 1] === ha2[lim2 - 1]) {
      lim1--;
      lim2--;
    }
    if (off1 === lim1) for (; off2 < lim2; off2++) f2.ch[r2[off2] + 1] = 1;
    else if (off2 === lim2) for (; off1 < lim1; off1++) f1.ch[r1[off1] + 1] = 1;
    else {
      const [i1, i2] = split2(ha1, off1, lim1, ha2, off2, lim2, kvdf, kvdb, o);
      stack.push([i1, lim1, i2, lim2], [off1, i1, off2, i2]);
    }
  }
}
var changed = (f, i) => f.ch[i + 1] === 1;
function groupInit(f) {
  const g = { start: 0, end: 0 };
  while (changed(f, g.end)) g.end++;
  return g;
}
function groupNext(f, g) {
  if (g.end === f.n) return false;
  g.start = g.end + 1;
  for (g.end = g.start; changed(f, g.end); g.end++) ;
  return true;
}
function groupPrevious(f, g) {
  if (g.start === 0) return false;
  g.end = g.start - 1;
  for (g.start = g.end; changed(f, g.start - 1); g.start--) ;
  return true;
}
function slideDown(f, g) {
  if (g.end < f.n && f.ha[g.start] === f.ha[g.end]) {
    f.ch[g.start++ + 1] = 0;
    f.ch[g.end++ + 1] = 1;
    while (changed(f, g.end)) g.end++;
    return true;
  }
  return false;
}
function slideUp(f, g) {
  if (g.start > 0 && f.ha[g.start - 1] === f.ha[g.end - 1]) {
    f.ch[--g.start + 1] = 1;
    f.ch[--g.end + 1] = 0;
    while (changed(f, g.start - 1)) g.start--;
    return true;
  }
  return false;
}
function getIndent(rec) {
  let ret = 0;
  for (const c of rec) {
    if (!" 	\n\v\f\r".includes(c)) return ret;
    if (c === " ") ret += 1;
    else if (c === "	") ret += 8 - ret % 8;
    if (ret >= MAX_INDENT) return MAX_INDENT;
  }
  return -1;
}
function measureSplit(f, at2) {
  const m = { endOfFile: at2 >= f.n, indent: at2 >= f.n ? -1 : getIndent(f.recs[at2]), preBlank: 0, preIndent: -1, postBlank: 0, postIndent: -1 };
  for (let i = at2 - 1; i >= 0; i--) {
    m.preIndent = getIndent(f.recs[i]);
    if (m.preIndent !== -1) break;
    if (++m.preBlank === MAX_BLANKS) {
      m.preIndent = 0;
      break;
    }
  }
  for (let i = at2 + 1; i < f.n; i++) {
    m.postIndent = getIndent(f.recs[i]);
    if (m.postIndent !== -1) break;
    if (++m.postBlank === MAX_BLANKS) {
      m.postIndent = 0;
      break;
    }
  }
  return m;
}
function scoreAddSplit(m, s) {
  if (m.preIndent === -1 && m.preBlank === 0) s.penalty += 1;
  if (m.endOfFile) s.penalty += 21;
  const postBlank = m.indent === -1 ? 1 + m.postBlank : 0;
  const totalBlank = m.preBlank + postBlank;
  s.penalty += -30 * totalBlank;
  s.penalty += 6 * postBlank;
  const indent2 = m.indent !== -1 ? m.indent : m.postIndent;
  const anyBlanks = totalBlank !== 0;
  s.effectiveIndent += indent2;
  if (indent2 === -1 || m.preIndent === -1 || indent2 === m.preIndent) return;
  if (indent2 > m.preIndent) s.penalty += anyBlanks ? 10 : -4;
  else if (m.postIndent !== -1 && m.postIndent > indent2) s.penalty += anyBlanks ? 17 : 24;
  else s.penalty += anyBlanks ? 17 : 23;
}
var scoreCmp = (a, b) => 60 * (Number(a.effectiveIndent > b.effectiveIndent) - Number(a.effectiveIndent < b.effectiveIndent)) + (a.penalty - b.penalty);
function bug(what) {
  throw new Error(`xdiff: ${what}`);
}
function compact(f, o) {
  const g = groupInit(f);
  const go = groupInit(o);
  for (; ; ) {
    if (g.end !== g.start) {
      let groupsize;
      let endMatchingOther;
      let earliestEnd;
      do {
        groupsize = g.end - g.start;
        endMatchingOther = -1;
        while (slideUp(f, g)) if (!groupPrevious(o, go)) bug("group sync broken sliding up");
        earliestEnd = g.end;
        if (go.end > go.start) endMatchingOther = g.end;
        for (; ; ) {
          if (!slideDown(f, g)) break;
          if (!groupNext(o, go)) bug("group sync broken sliding down");
          if (go.end > go.start) endMatchingOther = g.end;
        }
      } while (groupsize !== g.end - g.start);
      if (g.end === earliestEnd) {
      } else if (endMatchingOther !== -1) {
        while (go.end === go.start) {
          if (!slideUp(f, g)) bug("match disappeared");
          if (!groupPrevious(o, go)) bug("group sync broken sliding to match");
        }
      } else {
        let shift = max(earliestEnd, g.end - groupsize - 1, g.end - INDENT_HEURISTIC_MAX_SLIDING);
        let best = -1;
        let bestScore = { effectiveIndent: 0, penalty: 0 };
        for (; shift <= g.end; shift++) {
          const score2 = { effectiveIndent: 0, penalty: 0 };
          scoreAddSplit(measureSplit(f, shift), score2);
          scoreAddSplit(measureSplit(f, shift - groupsize), score2);
          if (best === -1 || scoreCmp(score2, bestScore) <= 0) {
            bestScore = score2;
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
function script(f1, f2) {
  const out = [];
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
var enc3 = new TextEncoder();
var dec = new TextDecoder();
function funcName(rec) {
  if (!/^[A-Za-z_$]/.test(rec)) return null;
  let bytes = enc3.encode(rec);
  if (bytes.length > 80) bytes = bytes.subarray(0, 80);
  let len2 = bytes.length;
  while (len2 > 0 && [32, 9, 10, 11, 12, 13].includes(bytes[len2 - 1])) len2--;
  return dec.decode(bytes.subarray(0, len2));
}
var emit = (prefix, rec) => prefix + rec + (rec.endsWith("\n") ? "" : "\n\\ No newline at end of file\n");
var range = (s, c) => `${c ? s : s - 1}${c === 1 ? "" : `,${c}`}`;
function hunks(a, b) {
  const f1 = { recs: records(a), ha: [], n: 0, ch: new Uint8Array(0) };
  const f2 = { recs: records(b), ha: [], n: 0, ch: new Uint8Array(0) };
  const classes = /* @__PURE__ */ new Map();
  for (const f of [f1, f2]) {
    f.n = f.recs.length;
    f.ch = new Uint8Array(f.n + 2);
    f.ha = f.recs.map((r) => {
      let c = classes.get(r);
      if (c === void 0) classes.set(r, c = classes.size);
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
    while (last + 1 < changes.length && changes[last + 1].i1 - (changes[last].i1 + changes[last].chg1) <= 2 * CONTEXT) last++;
    const first = changes[k];
    const end = changes[last];
    let s1 = max(first.i1 - CONTEXT, 0);
    let s2 = max(first.i2 - CONTEXT, 0);
    const lctx = min(CONTEXT, f1.n - (end.i1 + end.chg1), f2.n - (end.i2 + end.chg2));
    const e1 = end.i1 + end.chg1 + lctx;
    const e2 = end.i2 + end.chg2 + lctx;
    for (let l = s1 - 1; l !== funcPrev && l >= 0 && l < f1.n; l--) {
      const name2 = funcName(f1.recs[l]);
      if (name2 !== null) {
        func = name2;
        break;
      }
    }
    funcPrev = s1 - 1;
    out += `@@ -${range(s1 + 1, e1 - s1)} +${range(s2 + 1, e2 - s2)} @@${func ? " " + func : ""}
`;
    for (; s2 < first.i2; s2++) out += emit(" ", f2.recs[s2]);
    for (let x = k; ; x++) {
      const c = changes[x];
      for (; s1 < c.i1 && s2 < c.i2; s1++, s2++) out += emit(" ", f2.recs[s2]);
      for (s1 = c.i1; s1 < c.i1 + c.chg1; s1++) out += emit("-", f1.recs[s1]);
      for (s2 = c.i2; s2 < c.i2 + c.chg2; s2++) out += emit("+", f2.recs[s2]);
      if (x === last) break;
      s1 = c.i1 + c.chg1;
      s2 = c.i2 + c.chg2;
    }
    for (s2 = end.i2 + end.chg2; s2 < e2; s2++) out += emit(" ", f2.recs[s2]);
    k = last + 1;
  }
  return out;
}
var ZERO = "0000000";
var MODE = "100644";
var abbrev = (id) => id.slice(0, 7);
function quote(prefix, name2) {
  const path = prefix + name2;
  if (!/[\x00-\x1f"\\\x7f-\u{10ffff}]/u.test(path)) return path;
  const esc = { "\x07": "\\a", "\b": "\\b", "	": "\\t", "\n": "\\n", "\v": "\\v", "\f": "\\f", "\r": "\\r", '"': '\\"', "\\": "\\\\" };
  let out = '"';
  for (const byte of enc3.encode(path)) {
    const c = String.fromCharCode(byte);
    if (esc[c] !== void 0) out += esc[c];
    else if (byte < 32 || byte >= 127) out += "\\" + byte.toString(8).padStart(3, "0");
    else out += c;
  }
  return out + '"';
}
function treeDiff(a, b, blob) {
  const renames = detectRenames(a, b, blob);
  const from = new Set(renames.map((r) => r.from));
  const to = new Map(renames.map((r) => [r.to, r]));
  const names = [.../* @__PURE__ */ new Set([...Object.keys(a), ...Object.keys(b)])].sort(byName);
  const out = [];
  for (const name2 of names) {
    const ia = Object.hasOwn(a, name2) ? a[name2] : null;
    const ib = Object.hasOwn(b, name2) ? b[name2] : null;
    if (ia === ib) continue;
    if (ib === null && from.has(name2)) continue;
    const r = to.get(name2);
    const old = r ? r.from : ia === null ? null : name2;
    const now = ib === null ? null : name2;
    const oldId = r ? a[r.from] : ia;
    const pa = old ?? now;
    const pb = now ?? old;
    let head = `diff --git ${quote("a/", pa)} ${quote("b/", pb)}
`;
    if (old === null) head += `new file mode ${MODE}
`;
    else if (now === null) head += `deleted file mode ${MODE}
`;
    if (r) head += `similarity index ${r.similarity}%
rename from ${quote("", r.from)}
rename to ${quote("", r.to)}
`;
    if (oldId === ib) {
      out.push({ a: old, b: now, patch: head });
      continue;
    }
    head += `index ${oldId === null ? ZERO : abbrev(oldId)}..${ib === null ? ZERO : abbrev(ib)}${old !== null && now !== null ? ` ${MODE}` : ""}
`;
    const ta = oldId === null ? "" : blob(oldId);
    const tb = ib === null ? "" : blob(ib);
    const fa = old === null ? "/dev/null" : quote("a/", old);
    const fb = now === null ? "/dev/null" : quote("b/", now);
    if (isBinary(ta) || isBinary(tb)) {
      out.push({ a: old, b: now, patch: `${head}Binary files ${fa} and ${fb} differ
` });
      continue;
    }
    const body = hunks(ta, tb);
    out.push({ a: old, b: now, patch: body ? `${head}--- ${fa}
+++ ${fb}
${body}` : head });
  }
  return out;
}

// src/versions/session.ts
import YAML from "yaml";
var EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
var TOOL_VERBS = [
  "init",
  "migrate",
  "push",
  "pull",
  "fetch",
  "promote",
  "adopt",
  "drop",
  "reopen",
  "archive",
  "capture",
  "reorder"
];
var WORKTREE = "WORKTREE";
var revLabel = (sha) => sha === WORKTREE ? "uncommitted" : sha.slice(0, 7);
var HOLDS = {
  staging: (st) => st === "draft" || st === "ready",
  prod: (st) => st === "posted"
};
function commitKind(subject) {
  const m = /^thrds: ([a-z-]+)/.exec(subject);
  if (m === null) return "edit";
  return TOOL_VERBS.includes(m[1]) ? m[1] : "thrds";
}
var SYNC_RE = /^thrds: (push|pull) ([\w-]+)/;
var THREAD_FILE_RE = /^(\d{2})-([a-zA-Z0-9_-]+)\.md$/;
function parseThreadFilename(name2) {
  const m = THREAD_FILE_RE.exec(name2);
  return m === null ? null : [Number(m[1]), m[2]];
}
var EMOJI_IMG_RE = new RegExp(`!\\[:([a-z0-9_+\\-]+):\\]\\(([^)${WS}]+)\\)`, "gu");
var PREAMBLE_SLUG = "preamble";
var PREAMBLE_INDEX = 0;
var get = (o, k) => (isDict(o) ? o[k] : void 0) ?? null;
function pyList(v) {
  if (Array.isArray(v)) return [...v];
  if (typeof v === "string") return [...v];
  if (isDict(v)) return Object.keys(v);
  return [];
}
function pyIn(x, by) {
  if (Array.isArray(by)) return by.includes(x);
  if (typeof by === "string") return by.includes(x);
  if (isDict(by)) return Object.hasOwn(by, x);
  return false;
}
function channelLabel(state, channel, threadTs) {
  if (channel === null || channel === void 0) return null;
  const names = truthy(state.channel_names) ? state.channel_names : {};
  const name2 = typeof channel === "string" ? get(names, channel) : null;
  const label = truthy(name2) ? `#${str(name2)}` : channel;
  return truthy(threadTs) ? `${str(label)} (reply to ${str(threadTs)})` : label;
}
function threadMeta(state, slug) {
  const threads = truthy(state.threads) ? state.threads : {};
  const entry = get(threads, slug);
  if (isDict(entry)) {
    const remotes = truthy(entry.remotes) ? entry.remotes : {};
    const prod = { ...truthy(get(remotes, "prod")) ? get(remotes, "prod") : {} };
    const staging = { ...truthy(get(remotes, "staging")) ? get(remotes, "staging") : {} };
    if (truthy(entry.posted_msg_ts)) prod.msg_ts = entry.posted_msg_ts;
    if (isDict(entry.target)) {
      if (!Object.hasOwn(prod, "channel")) prod.channel = entry.target.channel ?? null;
      if (!Object.hasOwn(prod, "thread_ts")) prod.thread_ts = entry.target.thread_ts ?? null;
    }
    const channel = truthy(prod.channel) ? prod.channel : state.prod_channel ?? null;
    const ids = {};
    for (const [name2, p] of [["prod", prod], ["staging", staging]]) ids[name2] = pyList(truthy(p.msg_ts) ? p.msg_ts : []);
    const st = Object.hasOwn(entry, "state") ? entry.state ?? null : "draft";
    return [st, channelLabel(state, channel, prod.thread_ts ?? null), ids];
  }
  const prodThreads = truthy(state.prod_threads) ? state.prod_threads : {};
  const posted = isDict(prodThreads) ? Object.entries(prodThreads).filter(([, by]) => pyIn(slug, by)).map(([c]) => c) : [];
  if (posted.length) return ["posted", channelLabel(state, posted[0], null), {}];
  if (state.doc_path !== void 0 && state.doc_path !== null) return ["draft", channelLabel(state, state.prod_channel ?? null, null), {}];
  return [null, null, {}];
}
function messages(thread, fm, ids) {
  const ours = thread.messages.flatMap((m, i) => m.author === null ? [i] : []);
  const msgIds = /* @__PURE__ */ new Map();
  for (const [remote, ts] of Object.entries(ids)) {
    if (ts.length && ts.length === ours.length) {
      ours.forEach((i, k) => {
        const list = msgIds.get(i) ?? [];
        list.push(`${remote}:${str(ts[k])}`);
        msgIds.set(i, list);
      });
    }
  }
  return thread.messages.map((m, i) => {
    let sender = null;
    let icon = null;
    if (m.author !== null) sender = `@${m.author}`;
    else {
      const ref = i === 0 ? fm.op_sender : m.sender;
      if (ref !== null) {
        const p = Object.hasOwn(fm.senders, ref) ? fm.senders[ref] : null;
        sender = p !== null && p.name ? p.name : ref;
        if (p !== null) icon = p.icon_url || p.icon_emoji;
      }
    }
    return { md: m.content, blocks: parseBlocks(m.content), sender, icon, ids: msgIds.get(i) ?? [] };
  });
}
function parse(text, slug) {
  try {
    const p = parseThread(text, slug);
    return { thread: p.thread, frontmatter: p.frontmatter, error: null, text: "" };
  } catch (e) {
    return { thread: null, frontmatter: emptyFrontmatter(), error: e.message, text };
  }
}
function snapThread(slug, index, file, parsed, state) {
  const [st, target, ids] = threadMeta(state, slug);
  if (parsed.thread === null) {
    return { slug, index, file, state: st, target, error: parsed.error, messages: [{ md: parsed.text, blocks: parseBlocks(parsed.text), sender: null, icon: null, ids: [] }] };
  }
  return { slug, index, file, state: st, target, error: null, messages: messages(parsed.thread, parsed.frontmatter, ids) };
}
function legacyThreads(text, file, state) {
  const parsed = parseDoc(text);
  const fm = emptyFrontmatter(parsed.frontmatter.senders);
  const out = [];
  if (parsed.doc.preamble) {
    const t = { messages: [{ content: parsed.doc.preamble, author: null, sender: null }], slug: PREAMBLE_SLUG };
    out.push(snapThread(PREAMBLE_SLUG, PREAMBLE_INDEX, file, parse(serializeThread(t, fm), PREAMBLE_SLUG), state));
  }
  parsed.doc.threads.forEach((t, k) => {
    const slug = t.slug || `thread-${k + 1}`;
    const textI = serializeThread({ messages: t.messages, slug }, fm);
    out.push(snapThread(slug, k + 1, file, parse(textI, slug), state));
  });
  return out;
}
function stem(name2) {
  const base = name2.slice(name2.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}
var emojiIn = (text) => [...text.matchAll(EMOJI_IMG_RE)].map((m) => [m[1], m[2]]);
var Session = class {
  constructor(source, opts = {}) {
    this.source = source;
    const { docHint = null, ...t } = opts;
    this.differ = new Differ({ ...DEFAULTS, ...t });
    this.docHint = docHint;
  }
  source;
  differ;
  docHint;
  revs = null;
  bySha = null;
  snaps = /* @__PURE__ */ new Map();
  diffs = /* @__PURE__ */ new Map();
  parsed = /* @__PURE__ */ new Map();
  /** Trees no commit has (`sync`'s comparison bases), by a made-up key. */
  extra = /* @__PURE__ */ new Map();
  tree(sha) {
    return this.extra.get(sha) ?? this.source.tree(sha);
  }
  /** The commits reachable from `HEAD`, newest first, each with its `kind`. */
  revisions() {
    if (this.revs === null) {
      this.revs = this.source.revisions().map((r) => ({ ...r, refs: [...r.refs], kind: commitKind(r.message) }));
      this.bySha = new Map(this.revs.map((r) => [r.sha, r]));
    }
    return this.revs;
  }
  revision(sha) {
    this.revisions();
    const r = this.bySha.get(sha);
    if (r === void 0) throw new Error(`no commit ${sha}`);
    return r;
  }
  /** `resolve(rev)`: a full sha from a hex prefix or a `HEAD`, `HEAD~n`, `HEAD^` name (first parents only). */
  resolve(rev) {
    const revs = this.revisions();
    if (rev === WORKTREE && this.bySha.has(rev)) return rev;
    if (rev === EMPTY_TREE) return rev;
    if (/^[0-9a-f]{4,64}$/.test(rev)) {
      const hits = revs.filter((r) => r.sha.startsWith(rev));
      if (hits.length !== 1) throw new Error(hits.length ? `ambiguous revision: ${rev}` : `not a revision: ${rev}`);
      return hits[0].sha;
    }
    const m = /^HEAD((?:[~^]\d*)*)$/.exec(rev);
    if (m === null || !revs.length) throw new Error(`not a revision: ${rev}`);
    let sha = revs[0].sha === WORKTREE ? revs[0].parent : revs[0].sha;
    for (const step of m[1].match(/[~^]\d*/g) ?? []) {
      const n = step.length > 1 ? Number(step.slice(1)) : 1;
      if (step[0] === "^" && n > 1) throw new Error(`not a revision: ${rev} (only first parents are known)`);
      for (let k = 0; k < (step[0] === "^" ? Math.min(n, 1) : n); k++) {
        const p = this.revision(sha).parent;
        if (p === null) throw new Error(`not a revision: ${rev}`);
        sha = p;
      }
    }
    return sha;
  }
  /** `sha`'s first parent, or the empty tree for a root commit. */
  parent(sha) {
    return this.revision(sha).parent ?? EMPTY_TREE;
  }
  loadState(names) {
    for (const [name2, load] of [
      ["thrds.yml", (s) => YAML.parse(s, { version: "1.1" })],
      ["thrds.json", (s) => JSON.parse(s)]
    ]) {
      if (Object.hasOwn(names, name2)) {
        const data = load(this.source.blob(names[name2]));
        return isDict(data) ? data : {};
      }
    }
    return {};
  }
  /** `thrds.yml` (or legacy `thrds.json`) at commit `sha`; empty when the tree has neither. */
  state(sha) {
    return sha === EMPTY_TREE ? {} : this.loadState(this.tree(sha));
  }
  /** `thrds.yml`'s `user_names` at the newest revision: user id → the name Slack shows in a mention (`<@U…>`). A
   * display-only cache, like `channel_names`, that `push` and `pull` only add to, so the newest is the most complete
   * and serves every revision. */
  userNames() {
    const newest = this.revisions()[0];
    const names = newest === void 0 ? null : get(this.state(newest.sha), "user_names");
    return isDict(names) ? Object.fromEntries(Object.entries(names).filter((e) => typeof e[1] === "string")) : {};
  }
  /** The gist mirror's git remote (`thrds.yml`'s `gist_remote`, default `g`, newest revision), or `null` without a
   * gist. */
  gistRemote() {
    const newest = this.revisions()[0];
    const state = newest === void 0 ? {} : this.state(newest.sha);
    if (!truthy(get(state, "gist_id"))) return null;
    const remote = get(state, "gist_remote");
    return typeof remote === "string" && remote !== "" ? remote : "g";
  }
  /** The session at commit `sha`. */
  snapshot(sha) {
    let snap = this.snaps.get(sha);
    if (snap === void 0) {
      snap = sha === EMPTY_TREE ? { sha, layout: "empty", threads: [], emoji: {} } : this.buildSnapshot(sha);
      this.snaps.set(sha, snap);
    }
    return snap;
  }
  buildSnapshot(sha) {
    const names = this.tree(sha);
    const state = this.loadState(names);
    const emoji = {};
    const files = Object.keys(names).flatMap((n) => {
      const p = parseThreadFilename(n);
      return p === null ? [] : [[p, n]];
    }).sort(([[ia, sa], na], [[ib, sb], nb]) => ia - ib || (sa < sb ? -1 : sa > sb ? 1 : 0) || (na < nb ? -1 : na > nb ? 1 : 0));
    if (files.length) {
      const threads2 = files.map(([[index, slug], name2]) => {
        const k = `${names[name2]}\0${slug}`;
        let parsed = this.parsed.get(k);
        if (parsed === void 0) {
          const text2 = this.source.blob(names[name2]);
          parsed = parse(text2, slug);
          parsed.text = text2;
          this.parsed.set(k, parsed);
        }
        for (const [n, f] of emojiIn(parsed.text)) emoji[n] = f;
        return snapThread(slug, index, name2, parsed, state);
      });
      return { sha, layout: "threads", threads: threads2, emoji };
    }
    let doc = truthy(state.doc_path) ? state.doc_path : this.docHint;
    if (typeof doc !== "string" || !Object.hasOwn(names, doc)) {
      const mds = Object.keys(names).filter((n) => n.endsWith(".md") && n.toLowerCase() !== "readme.md");
      doc = mds.length === 1 ? mds[0] : null;
    }
    if (doc === null) return { sha, layout: "empty", threads: [], emoji: {} };
    const file = doc;
    const text = this.source.blob(names[file]);
    for (const [n, f] of emojiIn(text)) emoji[n] = f;
    let threads;
    try {
      threads = legacyThreads(text, file, state);
    } catch (e) {
      threads = [{ slug: stem(file), index: null, file, error: e.message, state: null, target: null, messages: [{ md: text, blocks: parseBlocks(text), sender: null, icon: null, ids: [] }] }];
    }
    return { sha, layout: "doc", threads, emoji };
  }
  /** Thread slugs renamed from `a` to `b` (old → new), paired as `git diff -M` pairs files (`renames.ts`). */
  renames(a, b) {
    if (a === EMPTY_TREE) return {};
    const ta = this.tree(a);
    const tb = this.tree(b);
    const found = {};
    for (const { from, to } of detectRenames(ta, tb, (id) => this.source.blob(id))) {
      const po = parseThreadFilename(from);
      const pn = parseThreadFilename(to);
      if (po && pn && po[1] !== pn[1]) found[po[1]] = pn[1];
    }
    return found;
  }
  /** `/api/lines`' `files`: `git diff -M a b`, one patch per changed file (`lines.ts`); `a` `null` is `b`'s
   * first parent. */
  lines(a, b) {
    const from = a ?? this.parent(b);
    return treeDiff(from === EMPTY_TREE ? {} : this.tree(from), this.tree(b), (id) => this.source.blob(id));
  }
  /** `a` → `b`; `a` `null` is `b`'s first parent (the empty tree for a root commit). */
  diff(a, b, ws = false) {
    const from = a ?? this.parent(b);
    const k = `${from}\0${b}\0${ws}`;
    let d = this.diffs.get(k);
    if (d === void 0) {
      const sa = this.snapshot(from);
      const sb = this.snapshot(b);
      const slugsA = new Set(sa.threads.map((t) => t.slug));
      const slugsB = new Set(sb.threads.map((t) => t.slug));
      const changed2 = slugsA.size !== slugsB.size || [...slugsA].some((s) => !slugsB.has(s));
      d = this.differ.diff(sa, sb, changed2 ? this.renames(from, b) : {}, ws);
      this.diffs.set(k, d);
    }
    return d;
  }
  /**
   * `/api/revisions`' `revisions`: each with its `summary` against its first parent, and its `changes`: against its
   * first parent too, but for a `push`, against `since`, the last sync with the same target on its first-parent line
   * (a `push` or `pull` of it, or an `adopt`; the empty tree for a first push): what the push sent.
   */
  timeline() {
    const revs = this.revisions();
    const bySha = new Map(revs.map((r) => [r.sha, r]));
    const sinceOf = (r) => {
      const target = r.kind === "push" ? SYNC_RE.exec(r.message)?.[2] : void 0;
      if (target === void 0) return void 0;
      for (let o = r.parent === null ? void 0 : bySha.get(r.parent); o !== void 0; o = o.parent === null ? void 0 : bySha.get(o.parent)) {
        if (o.kind === "adopt" || SYNC_RE.exec(o.message)?.[2] === target) return o.sha;
      }
      return EMPTY_TREE;
    };
    const users = this.userNames();
    return revs.map((r) => {
      const since = sinceOf(r);
      const d = this.diff(r.parent, r.sha);
      const changes = changesOf(since === void 0 ? d : this.diff(since, r.sha), users);
      if (changes.bookkeeping && this.spacingOnly(since ?? r.parent ?? EMPTY_TREE, r.sha)) changes.wsOnly = true;
      return { ...r, summary: d.summary, changes, ...since === void 0 ? {} : { since } };
    });
  }
  /**
   * `/api/revisions`' `sync`: how far the gist mirror's branch is behind, and, for `staging` and `prod`, how the
   * newest version (the working tree's, if it differs) differs from what the remote last showed. A snapshot holds
   * only thread files, and often isn't in `HEAD`'s history, so each is compared as the newest version's tree with
   * the snapshot's copy of each thread the remote holds swapped in (or that thread's file removed, when the remote
   * hasn't got it): its `thrds.yml` pairs the messages as a push would.
   */
  sync() {
    const revs = this.revisions();
    const remotes = this.source.remotes?.() ?? {};
    let gist = null;
    const g = this.gistRemote();
    if (g !== null) {
      const mine = (ref2) => ref2.startsWith(`${g}/`);
      const line = [];
      for (let r = revs.find((x) => x.sha !== WORKTREE); r !== void 0; r = r.parent === null ? void 0 : this.bySha.get(r.parent)) line.push(r);
      const ref = revs.flatMap((r) => r.refs).find(mine) ?? Object.keys(remotes).find(mine);
      if (ref !== void 0) {
        const at2 = line.findIndex((r) => r.refs.includes(ref) || r.sha === remotes[ref]?.sha);
        gist = { ref, behind: at2 >= 0 ? at2 : null };
      }
    }
    const out = [];
    const newest = revs[0];
    const snap = newest === void 0 ? null : this.snapshot(newest.sha);
    if (newest !== void 0 && snap.layout === "threads") {
      const users = this.userNames();
      for (const name2 of ["staging", "prod"]) {
        const remote = remotes[name2];
        const held = snap.threads.filter((t) => HOLDS[name2](t.state));
        if (remote === void 0 || !held.length) continue;
        const theirs = this.tree(remote.sha);
        const bySlug = new Map(
          Object.keys(theirs).flatMap((n) => {
            const p = parseThreadFilename(n);
            return p === null ? [] : [[p[1], n]];
          })
        );
        const base = { ...this.tree(newest.sha) };
        for (const t of held) {
          const n = bySlug.get(t.slug);
          if (n === void 0) delete base[t.file];
          else base[t.file] = theirs[n];
        }
        const key = `${name2}@${remote.sha}:${newest.sha}`;
        this.extra.set(key, base);
        const changes = changesOf(this.diff(key, newest.sha), users);
        if (changes.bookkeeping && this.spacingOnly(key, newest.sha)) changes.wsOnly = true;
        out.push({ name: name2, sha: remote.sha, time: remote.time, changes });
      }
    }
    return { gist, remotes: out };
  }
  /** Whether `a`'s and `b`'s files differ, and only in whitespace: a doubled space, or a trailing one the parser
   * drops before the diff sees it. */
  spacingOnly(a, b) {
    const ta = a === EMPTY_TREE ? {} : this.tree(a);
    const tb = this.tree(b);
    const text = (t, f) => t[f] === void 0 ? "" : this.source.blob(t[f]).replace(/\s+/g, "");
    const differ = [.../* @__PURE__ */ new Set([...Object.keys(ta), ...Object.keys(tb)])].filter((f) => ta[f] !== tb[f]);
    return differ.length > 0 && differ.every((f) => text(ta, f) === text(tb, f));
  }
  /** `/api/snapshot/<sha>`: the snapshot in the diff's shape, every thread, message and block unchanged. */
  snapshotJson(sha) {
    const snap = this.snapshot(sha);
    const d = this.differ.diff(snap, snap);
    return { sha, layout: snap.layout, threads: d.threads, emoji: d.emoji };
  }
  chain() {
    const revs = this.revisions();
    const out = [];
    let r = revs[0];
    while (r !== void 0) {
      out.push(r);
      r = r.parent ? this.bySha.get(r.parent) : void 0;
    }
    return out;
  }
  /** `/api/history`: message `index` of thread `slug` at `sha`, followed along `HEAD`'s first-parent chain: each
   * revision where it was added or changed, with its diff from the previous version. */
  history(sha, slug, index) {
    const chain = this.chain();
    const pos = chain.findIndex((r) => r.sha === sha);
    if (pos < 0) throw new Error(`${revLabel(sha)} isn't on HEAD's first-parent chain`);
    if (this.snapshot(sha).threads.find((t) => t.slug === slug)?.messages[index] === void 0) {
      throw new RangeError(`no message ${slug} [${index}] at ${revLabel(sha)}`);
    }
    const found = [];
    let s = slug;
    let i = index;
    for (const r of chain.slice(pos)) {
      found.unshift([r.sha, s, i]);
      const t = findThread(this.diff(r.parent, r.sha), s);
      if (t === null) break;
      const m = t.messages.find((m2) => m2.b === i);
      if (m === void 0 || m.op === "ins" || t.op === "ins") break;
      s = t.events.find((e) => e.type === "rename")?.from ?? s;
      i = m.a;
    }
    s = slug;
    i = index;
    for (const r of chain.slice(0, pos).reverse()) {
      const t = findThread(this.diff(r.parent, r.sha), s, true);
      if (t === null) break;
      const m = t.messages.find((m2) => m2.a === i);
      if (m === void 0 || m.b === null) break;
      s = t.slug;
      i = m.b;
      found.push([r.sha, s, i]);
    }
    const out = [];
    let prev = null;
    for (const [rsha, ts, ti] of found) {
      const t = this.snapshot(rsha).threads.find((t2) => t2.slug === ts);
      const msg = t.messages[ti];
      if (prev !== null && messageKeyEq(prev, msg)) continue;
      const r = this.revision(rsha);
      out.push({ sha: rsha, time: r.time, message: r.message, kind: r.kind, slug: ts, index: ti, diff: this.differ.messageDiff(prev, msg) });
      prev = msg;
    }
    return out;
  }
};
var messageKeyEq = (a, b) => messageKey(a) === messageKey(b);
function findThread(d, slug, before = false) {
  for (const t of d.threads) {
    if (before) {
      const old = t.events.find((e) => e.type === "rename")?.from ?? null;
      if ((old || t.slug) === slug && t.op !== "ins") return t;
    } else if (t.slug === slug && t.op !== "del") return t;
  }
  return null;
}

// src/versions/text.ts
var PROSE_KINDS = /* @__PURE__ */ new Set(["para", "item", "heading", "quote"]);
function elMd(el) {
  const t = el.type;
  if (t === "text") {
    const s = el.text;
    const style = el.style ?? {};
    let core = rstrip(s, " 	\n");
    const trail = s.slice(core.length);
    if (core && !el.prefix) {
      if (style.code) core = `\`${core}\``;
      if (style.bold) core = `**${core}**`;
      if (style.italic) core = `_${core}_`;
      if (style.strike) core = `~~${core}~~`;
    }
    return core + trail;
  }
  if (t === "link") return el.text ? `[${el.text}](${el.url})` : el.url;
  if (t === "emoji") return `:${el.name}:`;
  if (t === "user") return `<@${el.user_id}>`;
  if (t === "channel") return `<#${el.channel_id}>`;
  if (t === "usergroup") return `<!subteam^${el.usergroup_id}>`;
  if (t === "broadcast") return `<!${el.range}>`;
  return `[${t}]`;
}
function segsText(segs) {
  const out = [];
  let runOp = "eq";
  let run = [];
  for (const s of [...segs, { op: "end", type: "text", text: "" }]) {
    if (s.op !== runOp) {
      const text = run.join("");
      out.push(runOp === "eq" ? text : runOp === "del" ? `[-${text}-]` : text ? `{+${text}+}` : "");
      runOp = s.op;
      run = [];
    }
    run.push(elMd(s));
  }
  return out.join("").replaceAll("****", "").replaceAll("~~~~", "");
}
function blockText(blk) {
  const k = blk.kind;
  if (PROSE_KINDS.has(k)) {
    const text = segsText(blk.segs);
    return k === "quote" ? text.split("\n").map((line) => "> " + line) : text.split("\n");
  }
  if (k === "code") {
    const mark = { eq: " ", del: "-", ins: "+" };
    return ["```" + blk.lang, ...blk.lines.map((x) => `${mark[x.op]}${x.text}`), "```"];
  }
  if (k === "table") {
    const mark = { same: " ", edit: "~", del: "-", ins: "+" };
    return blk.table.rows.map((r) => `${mark[r.op]}| ` + r.cells.map((c) => segsText(c.segs)).join(" | ") + " |");
  }
  if (k === "image") {
    const { a, b } = blk;
    if (eq(a, b)) return [`![${b.alt}](${b.url})`];
    return [a && `[-![${a.alt}](${a.url})-]`, b && `{+![${b.alt}](${b.url})+}`].filter(Boolean);
  }
  return [blk.md ?? ""];
}
var LABELS = { edit: "edited", ins: "added", del: "removed", same: "unchanged" };
function renderText(d, full = false) {
  const out = [`${revLabel(d.a)}..${revLabel(d.b)}  ${d.summary}`];
  if (d.layout) out.push(`layout: ${d.layout[0]} \u2192 ${d.layout[1]}`);
  for (const t of d.threads) {
    if (t.op === "same" && !t.events.length && !full) continue;
    const side = truthy(t.after) ? t.after : t.before;
    out.push("", `== ${t.slug} (${side.file}): ${LABELS[t.op]}`);
    for (const e of t.events) out.push(`   ${e.type}: ${str(e.from)} \u2192 ${str(e.to)}`);
    for (const m of t.messages) {
      if (m.op === "same" && !m.moved && !full) continue;
      const n = m.b ?? m.a;
      const what = LABELS[m.op] + (m.moved ? ", moved" : "");
      const sender = m.sender;
      const who2 = Array.isArray(sender) ? ` as ${str(sender[0])} \u2192 ${str(sender[1])}` : sender ? ` as ${sender}` : "";
      out.push(`-- message ${n + 1}${who2}: ${what}`);
      let elided = false;
      for (const blk of m.blocks) {
        if (blk.op === "same" && m.op === "edit" && !full) {
          if (!elided) {
            out.push("   \u2026");
            elided = true;
          }
          continue;
        }
        elided = false;
        out.push(...blockText(blk).map((line) => line ? "   " + line : ""));
      }
    }
  }
  return out.join("\n") + "\n";
}

// src/versions/index.ts
function memorySource({ revisions, trees, blobs, remotes = {} }) {
  return {
    revisions: () => revisions,
    remotes: () => remotes,
    tree: (sha) => {
      const t = trees[sha];
      if (t === void 0) throw new Error(`no tree for ${sha}`);
      return t;
    },
    blob: (id) => {
      const text = blobs[id];
      if (text === void 0) throw new Error(`no blob ${id}`);
      return text;
    }
  };
}
export {
  DEFAULTS,
  Differ,
  EMPTY_TREE,
  EditError,
  SNIPPET_CHARS,
  Session,
  WORKTREE,
  applyEdit,
  changesOf,
  commitKind,
  detectRenames,
  diffJson,
  editOps,
  hunks,
  linesJson,
  memorySource,
  messageBodies,
  messagePayload,
  messagesJson,
  parseBlocks,
  parseThreadFilename,
  planJson,
  renderText,
  revLabel,
  revisionsJson,
  segsText,
  summary,
  treeDiff
};
//# sourceMappingURL=versions.js.map