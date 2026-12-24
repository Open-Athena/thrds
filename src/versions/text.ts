/**
 * A diff as text, for `slck versions diff` (`thrds.versions.render_text`): each changed thread, its events, and each
 * changed message's blocks, as Markdown with git's word-diff marks (`[-removed-]{+added+}`).
 */
import type { Diff } from "./diff.js";
import type { El } from "./inline.js";
import { eq, rstrip, str, truthy } from "./py.js";
import { revLabel } from "./session.js";

const PROSE_KINDS = new Set(["para", "item", "heading", "quote"]);

type Seg = El & { op: string };
type Obj = Record<string, any>;

function elMd(el: Obj): string {
  const t = el.type;
  if (t === "text") {
    const s: string = el.text;
    const style: Obj = el.style ?? {};
    let core = rstrip(s, " \t\n");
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

/** Segments as Markdown with git's word-diff marks: `[-removed-]{+added+}`, one mark per run. */
export function segsText(segs: Seg[]): string {
  const out: string[] = [];
  let runOp = "eq";
  let run: string[] = [];
  for (const s of [...segs, { op: "end", type: "text", text: "" } as Seg]) {
    if (s.op !== runOp) {
      const text = run.join("");
      out.push(runOp === "eq" ? text : runOp === "del" ? `[-${text}-]` : text ? `{+${text}+}` : "");
      runOp = s.op;
      run = [];
    }
    run.push(elMd(s));
  }
  // Adjacent bold (or struck) elements: `**a****b**` reads as `**ab**`.
  return out.join("").replaceAll("****", "").replaceAll("~~~~", "");
}

function blockText(blk: Obj): string[] {
  const k: string = blk.kind;
  if (PROSE_KINDS.has(k)) {
    const text = segsText(blk.segs);
    return k === "quote" ? text.split("\n").map((line) => "> " + line) : text.split("\n");
  }
  if (k === "code") {
    const mark: Obj = { eq: " ", del: "-", ins: "+" };
    return ["```" + blk.lang, ...blk.lines.map((x: Obj) => `${mark[x.op]}${x.text}`), "```"];
  }
  if (k === "table") {
    const mark: Obj = { same: " ", edit: "~", del: "-", ins: "+" };
    return blk.table.rows.map((r: Obj) => `${mark[r.op]}| ` + r.cells.map((c: Obj) => segsText(c.segs)).join(" | ") + " |");
  }
  if (k === "image") {
    const { a, b } = blk;
    if (eq(a, b)) return [`![${b.alt}](${b.url})`];
    return [a && `[-![${a.alt}](${a.url})-]`, b && `{+![${b.alt}](${b.url})+}`].filter(Boolean);
  }
  return [blk.md ?? ""];
}

const LABELS: Obj = { edit: "edited", ins: "added", del: "removed", same: "unchanged" };

/** `render_text(d, full)`: unchanged blocks in a changed message show as `…` unless `full`. */
export function renderText(d: Diff, full = false): string {
  const out = [`${revLabel(d.a)}..${revLabel(d.b)}  ${d.summary}`];
  if (d.layout) out.push(`layout: ${d.layout[0]} → ${d.layout[1]}`);
  for (const t of d.threads as Obj[]) {
    if (t.op === "same" && !t.events.length && !full) continue;
    const side = truthy(t.after) ? t.after : t.before;
    out.push("", `== ${t.slug} (${side.file}): ${LABELS[t.op]}`);
    for (const e of t.events) out.push(`   ${e.type}: ${str(e.from)} → ${str(e.to)}`);
    for (const m of t.messages) {
      if (m.op === "same" && !m.moved && !full) continue;
      const n: number = m.b ?? m.a;
      const what = LABELS[m.op] + (m.moved ? ", moved" : "");
      const sender = m.sender;
      const who = Array.isArray(sender) ? ` as ${str(sender[0])} → ${str(sender[1])}` : sender ? ` as ${sender}` : "";
      out.push(`-- message ${n + 1}${who}: ${what}`);
      let elided = false;
      for (const blk of m.blocks) {
        if (blk.op === "same" && m.op === "edit" && !full) {
          if (!elided) {
            out.push("   …");
            elided = true;
          }
          continue;
        }
        elided = false;
        out.push(...blockText(blk).map((line) => (line ? "   " + line : "")));
      }
    }
  }
  return out.join("\n") + "\n";
}
