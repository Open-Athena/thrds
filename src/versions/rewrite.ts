/**
 * A bulk rewrite's change to one message, diffed as the version viewer diffs a message's versions: what Slack has
 * against what would be sent, both read as `slck pull` reads a message (`read.messageMarkdown`), so a change only in
 * how Slack stores the same thing (`&amp;`, `<url|text>`, `*bold*`) isn't one. `PlanView` loads this lazily: the
 * engine and its emoji table stay out of an app's main bundle.
 */
import type { PlannedAction, RewriteContent } from "../rewrite.js";
import { parseBlocks, PROSE_KINDS, type Block } from "./blocks.js";
import { DEFAULTS, Differ, type Message, type Thresholds } from "./diff.js";
import type { El } from "./inline.js";
import { W } from "./py.js";
import { messageMarkdown } from "./read.js";

export { messageMarkdown } from "./read.js";

/** A `:name:` left in text once the reader has turned the standard ones into characters (`inline.ts`'s pattern). */
const SHORTCODE_RE = new RegExp(`(?<![${W}:]):([a-z0-9_+\\-]+):(?![${W}:])`, "gu");

/** A text element's `:name:`s as emoji elements: Slack's own names (`:large_green_circle:`) and a workspace's custom
 * emoji, which a pulled doc writes as images (`![:name:](file)`) but a rewrite's sides hold as Slack text. The view
 * draws them from its emoji map; code keeps them as text. */
function namedEmoji(els: El[]): El[] {
  return els.flatMap((el): El[] => {
    if (el.type !== "text" || (el.style as { code?: true } | undefined)?.code) return [el];
    const s = el.text as string;
    const out: El[] = [];
    let pos = 0;
    for (const m of s.matchAll(SHORTCODE_RE)) {
      if (m.index > pos) out.push({ ...el, text: s.slice(pos, m.index) });
      out.push({ type: "emoji", name: m[1]! });
      pos = m.index + m[0].length;
    }
    if (pos === 0) return [el];
    if (pos < s.length) out.push({ ...el, text: s.slice(pos) });
    return out;
  });
}

/** A message's content as the engine's message: its Markdown and blocks (its sender is the plan view's to show). */
export function rewriteMessage(c: RewriteContent): Message {
  const md = messageMarkdown(c);
  const blocks = parseBlocks(md).map((b): Block => (PROSE_KINDS.has(b.kind) ? { ...b, els: namedEmoji(b.els) } : b));
  return { md, blocks, sender: null, icon: null, ids: [] };
}

/** A `Differ` per `pair` threshold, as the viewer's `?pair` sets it, with the similarity scores `merge` reads. */
const differs = new Map<number, Differ>();
export function differ(pair = DEFAULTS.pair): Differ {
  let d = differs.get(pair);
  if (d === undefined) {
    d = new Differ({ ...DEFAULTS, pair, scores: true } satisfies Thresholds);
    differs.set(pair, d);
  }
  return d;
}

/** An action's diff (`Differ.messageDiff`): `old` → `new`; a post's is all insertion, a delete's all deletion. */
export function rewriteDiff(a: PlannedAction, pair = DEFAULTS.pair): Record<string, unknown> {
  return differ(pair).messageDiff(a.old === null ? null : rewriteMessage(a.old), a.new === null ? null : rewriteMessage(a.new));
}
