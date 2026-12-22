/**
 * Inline Markdown as Slack `rich_text` elements: `thrds.tableblock.inline_elements`, ported pattern for pattern
 * (Python's `\w`, `\s` and `.` spelled out, so non-ASCII text tokenizes the same).
 */
import { emojize } from "./emoji.js";
import { eq, W, WS } from "./py.js";

export type Style = { bold?: true; italic?: true; strike?: true; code?: true };
export type El = Record<string, unknown> & { type: string };

const STYLE_KEYS = ["bold", "italic", "strike", "code"] as const;
type StyleKey = (typeof STYLE_KEYS)[number];

const rx = (src: string, flags = "") => new RegExp(src, `gu${flags}`);
const S = `[^${WS}]`;
const s = `[${WS}]`;
const DOT = "[^\\n]";

/** By priority: at the same position, an earlier one wins. */
const INLINE: [string, RegExp][] = [
  ["escape", rx(String.raw`\\([!-\/:-@\[-\x60{-~])`)],
  ["code", rx(String.raw`(\x60+)(${DOT}+?)(?<!\x60)\1(?!\x60)`)],
  ["br", rx(String.raw`<br${s}*\/?>`, "i")],
  ["emoji_img", rx(String.raw`!\[:([a-z0-9_+\-]+):\]\([^)${WS}]*\)`)],
  ["link", rx(String.raw`\[([^\]]+)\]\(([^)${WS}]+)\)`)],
  ["user", rx(String.raw`<@([UW][A-Z0-9]+)>`)],
  ["channel", rx(String.raw`<#(C[A-Z0-9]+)>`)],
  ["usergroup", rx(String.raw`<!subteam\^([A-Z0-9]+)>`)],
  ["broadcast", rx(String.raw`<!(here|channel|everyone)>`)],
  ["autolink", rx(String.raw`<(https?:\/\/[^${WS}<>]+)>`)],
  ["url", rx(String.raw`https?:\/\/[^${WS}<>]+`)],
  ["emoji", rx(String.raw`(?<![${W}:]):([a-z0-9_+\-]+):(?![${W}:])`)],
  ["bold_italic", rx(String.raw`\*\*\*(?=${S})([^*\n]+?)(?<=${S})\*\*\*`)],
  ["bold", rx(String.raw`\*\*(?=${S})((?:[^*\n]|\*[^*\n]+\*)+?)(?<=${S})\*\*`)],
  ["strike", rx(String.raw`~~(?=${S})(${DOT}+?)(?<=${S})~~`)],
  ["italic", rx(String.raw`(?<![*${W}])\*(?![*${WS}])((?:[^*\n]|\*\*[^*\n]+\*\*)+?)(?<!${s})\*(?![*${W}])`)],
  ["italic_", rx(String.raw`(?<![_${W}])_(?![_${WS}])(${DOT}+?)(?<![_${WS}])_(?![_${W}])`)],
];

const INLINE_PROSE = INLINE.filter(([kind]) => kind !== "br");

const EMPHASIS: Record<string, StyleKey[]> = {
  bold_italic: ["bold", "italic"],
  bold: ["bold"],
  strike: ["strike"],
  italic: ["italic"],
  italic_: ["italic"],
};

function styleDict(styles: Set<StyleKey>): Style {
  const out: Style = {};
  for (const k of STYLE_KEYS) if (styles.has(k)) out[k] = true;
  return out;
}

function text(t: string, styles: Set<StyleKey>): El {
  const el: El = { type: "text", text: t };
  if (styles.size) el.style = styleDict(styles);
  return el;
}

const URL_TRAIL = ".,;:!?'\"";

function urlEnd(str: string, start: number, end: number): number {
  while (end > start && URL_TRAIL.includes(str[end - 1]!)) end--;
  const count = (t: string, c: string) => t.split(c).length - 1;
  while (end > start && str[end - 1] === ")" && count(str.slice(start, end), ")") > count(str.slice(start, end), "(")) end--;
  return end;
}

function inline(str: string, styles: Set<StyleKey>, patterns: [string, RegExp][]): El[] {
  const out: El[] = [];
  let pos = 0;
  while (pos < str.length) {
    let best: [string, RegExpExecArray] | null = null;
    for (const [kind, re] of patterns) {
      re.lastIndex = pos;
      const m = re.exec(str);
      if (m !== null && (best === null || m.index < best[1].index)) best = [kind, m];
    }
    if (best === null) break;
    const [kind, m] = best;
    if (m.index > pos) out.push(text(str.slice(pos, m.index), styles));
    let end = m.index + m[0].length;
    const styled = styles.size ? { style: styleDict(styles) } : {};
    const g = (n: number) => m[n]!;
    switch (kind) {
      case "escape":
        out.push(text(g(1), styles));
        break;
      case "code":
        out.push(text(g(2), new Set([...styles, "code"])));
        break;
      case "br":
        out.push(text("\n", styles));
        break;
      case "emoji_img":
        out.push({ type: "emoji", name: g(1) });
        break;
      case "link": {
        const [t, url] = [g(1), g(2)];
        out.push({ type: "link", url, ...(t === url ? {} : { text: t }), ...styled });
        break;
      }
      case "user":
        out.push({ type: "user", user_id: g(1), ...styled });
        break;
      case "channel":
        out.push({ type: "channel", channel_id: g(1), ...styled });
        break;
      case "usergroup":
        out.push({ type: "usergroup", usergroup_id: g(1), ...styled });
        break;
      case "broadcast":
        out.push({ type: "broadcast", range: g(1), ...styled });
        break;
      case "autolink":
        out.push({ type: "link", url: g(1), ...styled });
        break;
      case "url":
        end = urlEnd(str, m.index, end);
        out.push({ type: "link", url: str.slice(m.index, end), ...styled });
        break;
      case "emoji":
        // Only standard emoji: a custom one is written `![:name:](file)` in a doc, and an unknown `:x:` is text.
        if (emojize(g(1)) === undefined) out.push(text(m[0], styles));
        else out.push({ type: "emoji", name: g(1) });
        break;
      default:
        out.push(...inline(g(1), new Set([...styles, ...EMPHASIS[kind]!]), patterns));
    }
    pos = end;
  }
  if (pos < str.length) out.push(text(str.slice(pos), styles));
  return out;
}

/** `inline_elements(md, br=…)`: adjacent text runs with the same style merged. */
export function inlineElements(md: string, br = true): El[] {
  const merged: El[] = [];
  for (const el of inline(md, new Set(), br ? INLINE : INLINE_PROSE)) {
    const prev = merged[merged.length - 1];
    if (prev !== undefined && el.type === "text" && prev.type === "text" && eq(el.style, prev.style)) {
      merged[merged.length - 1] = { ...prev, text: (prev.text as string) + (el.text as string) };
    } else {
      merged.push(el);
    }
  }
  return merged;
}
