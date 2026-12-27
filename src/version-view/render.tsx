/**
 * A semantic diff rendered as Slack shows the messages: words and cells marked `<ins>` / `<del>` inline (`side`
 * `both`), or one side of it (`a`: before, removals marked; `b`: after, additions marked) for side by side.
 * Inline elements render through `plan-view`'s `RichInline`, so a diff and a rewrite plan look the same.
 */
import { createContext, useContext, useState, type ReactNode } from "react";
import {
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  shift,
  useDismiss,
  useFloating,
  useFocus,
  useHover,
  useInteractions,
  useRole,
} from "@floating-ui/react";
import { Emoji, RichInline, type EmojiMap, type Json } from "../plan-view/slack.js";
import type { AlignedMessage, BlockDiff, ImageRef, ItemOp, MessageDiff, Op, Seg, Side, TableDiff, ThreadDiff, ThreadEvent } from "./types.js";

/** A tooltip on hover or focus. */
export function Tip({ tip, children }: { tip: ReactNode; children: ReactNode }): ReactNode {
  const [open, setOpen] = useState(false);
  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: setOpen,
    placement: "top",
    whileElementsMounted: autoUpdate,
    middleware: [offset(6), flip(), shift({ padding: 6 })],
  });
  const { getReferenceProps, getFloatingProps } = useInteractions([
    useHover(context, { move: false, delay: { open: 120 } }),
    useFocus(context),
    useDismiss(context),
    useRole(context, { role: "tooltip" }),
  ]);
  return (
    <>
      <span ref={refs.setReference} {...getReferenceProps()}>
        {children}
      </span>
      {open && (
        <FloatingPortal>
          <div ref={refs.setFloating} style={floatingStyles} className="tpv tvv-tip" {...getFloatingProps()}>
            {tip}
          </div>
        </FloatingPortal>
      )}
    </>
  );
}

/** Whether a segment (or line) with `op` shows on `side`. */
export const shows = (op: Op, side: Side): boolean => side === "both" || op === "eq" || (side === "a" ? op === "del" : op === "ins");

/** Whether an item (block, row, column, message) with `op` shows on `side`. */
export const itemShows = (op: ItemOp, side: Side): boolean => side === "both" || (side === "a" ? op !== "ins" : op !== "del");

function SegView({ seg, emoji }: { seg: Seg; emoji?: EmojiMap }): ReactNode {
  let node: ReactNode;
  if (seg.type === "link") {
    const url = seg.url ?? "";
    let label: ReactNode = seg.text || url;
    if (seg.style?.code) label = <code>{label}</code>;
    if (seg.style?.bold) label = <b>{label}</b>;
    if (seg.style?.italic) label = <i>{label}</i>;
    if (seg.style?.strike) label = <s>{label}</s>;
    node = (
      <Tip tip={<code>{url}</code>}>
        <a href={url} target="_blank" rel="noreferrer">
          {label}
        </a>
      </Tip>
    );
  } else if (seg.type === "emoji" && seg.unicode !== undefined) {
    node = (
      <span className="tpv-emoji" title={`:${seg.name}:`}>
        {seg.unicode}
      </span>
    );
  } else {
    node = <RichInline e={seg as unknown as Json} emoji={emoji} />;
  }
  if (seg.op === "ins") return <ins className="tvv-ins">{node}</ins>;
  if (seg.op === "del") return <del className="tvv-del">{node}</del>;
  return node;
}

export function Segs({ segs, side, emoji }: { segs: Seg[]; side: Side; emoji?: EmojiMap }): ReactNode {
  return (
    <>
      {segs
        .filter((s) => shows(s.op, side))
        .map((s, i) => (
          <SegView key={i} seg={s} emoji={emoji} />
        ))}
    </>
  );
}

function TableView({ t, side, emoji }: { t: TableDiff; side: Side; emoji?: EmojiMap }): ReactNode {
  const cols = t.cols.map((op, i) => ({ op, i })).filter((c) => itemShows(c.op, side));
  return (
    <table className="tvv-table">
      <tbody>
        {t.rows
          .filter((r) => itemShows(r.op, side))
          .map((r, ri) => (
            <tr key={ri} className={`tvv-row-${r.op}`} data-change={r.op !== "same" || undefined}>
              {cols.map((c) => {
                const cell = r.cells[c.i] ?? { op: "same", segs: [] };
                const Tag = r.header ? "th" : "td";
                return (
                  <Tag key={c.i} className={`tvv-cell-${cell.op} tvv-col-${c.op}`} style={{ textAlign: (t.aligns[c.i] ?? undefined) as "left" | "center" | "right" | undefined }}>
                    <Segs segs={cell.segs} side={side} emoji={emoji} />
                  </Tag>
                );
              })}
            </tr>
          ))}
      </tbody>
    </table>
  );
}

/** A side's image URL: a hosted one as is, a session file through the server at that side's commit. */
export type ImageSrc = (ref: ImageRef, which: "a" | "b") => string;

function ImageView({ block, side, src }: { block: BlockDiff; side: Side; src: ImageSrc }): ReactNode {
  const { a, b } = block;
  const img = (ref: ImageRef, which: "a" | "b", cls: string) => (
    <img key={which} className={`tpv-image ${cls}`} src={src(ref, which)} alt={ref.alt} title={ref.alt} />
  );
  if (block.op === "same" && b) return img(b, "b", "");
  return (
    <div className="tvv-images">
      {a && side !== "b" && img(a, "a", "tvv-img-del")}
      {b && side !== "a" && img(b, "b", "tvv-img-ins")}
    </div>
  );
}

/** Slack's bullets by nesting level: `•`, `◦`, `▪`, then again. */
export const BULLETS = ["•", "◦", "▪"];

/** A list item's marker as Slack shows it: a bullet for `-` / `*` / `+`, by nesting level; else its number. */
export const marker = (prefix: string, level: number): string => {
  const m = prefix.trim();
  return /^[-*+]$/.test(m) ? BULLETS[level % BULLETS.length]! : m.replace(/\)$/, ".");
};

/** An item's nesting level on `side`: before (`a`) or after (`b`, `both`). */
const levelOn = (level: BlockDiff["level"], side: Side): number => (Array.isArray(level) ? level[side === "a" ? 0 : 1] : (level ?? 0));

function ItemView({ block, side, emoji, cls, change }: { block: BlockDiff; side: Side; emoji?: EmojiMap; cls: string; change: true | undefined }): ReactNode {
  const level = levelOn(block.level, side);
  const segs = block.segs ?? [];
  return (
    <div className={cls} data-change={change} style={{ marginLeft: `${level * 1.5}em` }}>
      <span className="tvv-marker">
        {segs
          .filter((s) => s.prefix && shows(s.op, side))
          .map((s, i) => {
            const m = marker(s.text ?? "", level);
            return s.op === "ins" ? (
              <ins key={i} className="tvv-ins">
                {m}
              </ins>
            ) : s.op === "del" ? (
              <del key={i} className="tvv-del">
                {m}
              </del>
            ) : (
              <span key={i}>{m}</span>
            );
          })}
      </span>
      <span className="tvv-item-body">
        <Segs segs={segs.filter((s) => !s.prefix)} side={side} emoji={emoji} />
      </span>
    </div>
  );
}

export interface RenderProps {
  side: Side;
  emoji?: EmojiMap;
  src: ImageSrc;
}

export { MERGE_DEFAULT } from "../plan-view/thresholds.js";
import { MERGE_DEFAULT } from "../plan-view/thresholds.js";

/**
 * How a changed prose block (paragraph, item, heading, quote) draws. In `rendered`, an edited block whose `sim` (the
 * word ratio of its two sides, from the engine's `scores`) is at least `MergeAt` is one line: removed words struck
 * through, added ones after them. Every other change draws as lines with a subtle background, red before and green
 * after, and only the changed words bright: an edited block below the threshold (or any edited block in `split`) as
 * its old line above its new one; a removed or added block with its `words`, the diff against the neighbor it pairs
 * with (the engine's `pair` threshold), or else no word highlights, since all of it changed. `Infinity` never merges;
 * a block without `sim` (a server that sends no scores) merges unless merging is off.
 */
export const MergeAt = createContext(MERGE_DEFAULT);

const PROSE_KINDS = new Set(["para", "item", "heading", "quote"]);

/** The lines a changed prose block shows on `side` when it isn't merged: each line's side, its segments, and its color. */
export function stackedLines(block: BlockDiff, side: Side): [Side, Seg[], "del" | "ins"][] {
  const segs = block.segs ?? [];
  const whole = segs.map((s) => ({ ...s, op: "eq" as const }));
  switch (block.op) {
    case "edit":
      return [
        ...(side === "b" ? [] : [["a", segs, "del"] as [Side, Seg[], "del"]]),
        ...(side === "a" ? [] : [["b", segs, "ins"] as [Side, Seg[], "ins"]]),
      ];
    case "del":
      return [["a", block.words ?? whole, "del"]];
    case "ins":
      return [["b", block.words ?? whole, "ins"]];
    default:
      return [];
  }
}

/**
 * A block that moved between messages (`movedTo` on its removed side, `movedFrom` on its added one) draws once, where
 * it went, under a note saying where from, unchanged but for the words it changed on the way (`words`); where it was,
 * a note says where it went (and, on the old side of `split`, the block too).
 */
function MovedBlock(props: RenderProps & { block: BlockDiff }): ReactNode {
  const { block, side } = props;
  const out = block.op === "del";
  const other = msgLabel((out ? block.movedTo : block.movedFrom)!);
  const note = (
    <div className={`tvv-moved-note tvv-moved-${out ? "out" : "in"}`} data-change>
      {out ? `moved to ${other} ↴` : `↳ moved from ${other}`}
    </div>
  );
  if (out && side === "both") return note;
  const segs = block.words ?? (block.segs ?? []).map((x) => ({ ...x, op: "eq" as const }));
  return (
    <>
      {note}
      <BlockBody {...props} block={{ ...block, op: block.words ? "edit" : "same", segs }} extra=" tvv-moved" />
    </>
  );
}

export function BlockDiffView(props: RenderProps & { block: BlockDiff }): ReactNode {
  const mergeAt = useContext(MergeAt);
  const { block, side } = props;
  if (!itemShows(block.op, side)) return null;
  if ((block.op === "del" && block.movedTo !== undefined) || (block.op === "ins" && block.movedFrom !== undefined)) {
    return <MovedBlock {...props} />;
  }
  const merged = block.op === "edit" && side === "both" && (block.sim ?? 1) >= mergeAt;
  if (block.op !== "same" && PROSE_KINDS.has(block.kind) && !merged) {
    return (
      <>
        {stackedLines(block, side).map(([s, segs, op], i) => (
          <BlockBody key={i} {...props} block={{ ...block, segs, op }} side={s} extra={` tvv-stacked tvv-stacked-${op}`} />
        ))}
      </>
    );
  }
  return <BlockBody {...props} />;
}

function BlockBody({ block, side, emoji, src, extra = "" }: RenderProps & { block: BlockDiff; extra?: string }): ReactNode {
  const cls = `tvv-block tvv-${block.kind} tvv-op-${block.op}${extra}`;
  const change = block.op !== "same" || undefined;
  switch (block.kind) {
    case "item":
      return <ItemView block={block} side={side} emoji={emoji} cls={cls} change={change} />;
    case "para":
    case "heading":
      return (
        <div className={cls} data-change={change}>
          <Segs segs={block.segs ?? []} side={side} emoji={emoji} />
        </div>
      );
    case "quote":
      return (
        <blockquote className={cls} data-change={change}>
          <Segs segs={block.segs ?? []} side={side} emoji={emoji} />
        </blockquote>
      );
    case "code":
      return (
        <pre className={cls} data-change={change}>
          {(block.lines ?? [])
            .filter((l) => shows(l.op, side))
            .map((l, i) => (
              <span key={i} className={`tvv-code-line tvv-code-${l.op}`}>
                {l.text}
                {"\n"}
              </span>
            ))}
        </pre>
      );
    case "table":
      return (
        <div className={cls} data-change={change}>
          {block.table && <TableView t={block.table} side={side} emoji={emoji} />}
        </div>
      );
    case "image":
      return (
        <div className={cls} data-change={change}>
          <ImageView block={block} side={side} src={src} />
        </div>
      );
    default:
      return (
        <div className={cls} data-change={change}>
          {block.md}
        </div>
      );
  }
}

function senderOn(sender: MessageDiff["sender"], side: Side): ReactNode {
  if (!Array.isArray(sender)) return sender;
  const [a, b] = sender;
  if (side === "a") return a;
  if (side === "b") return b;
  return (
    <>
      <del className="tvv-del">{a ?? "default"}</del> <ins className="tvv-ins">{b ?? "default"}</ins>
    </>
  );
}

const OP_LABEL: Record<ItemOp, string> = { same: "", edit: "edited", ins: "added", del: "removed" };

/** A message added whole from another, unchanged (a split: `split off [n]`), or removed whole into one (a merge:
 * `merged into [n]`), as the change list says it; else `null`. */
export function movedWhole(m: MessageDiff): string | null {
  const key = m.op === "ins" ? "movedFrom" : m.op === "del" ? "movedTo" : null;
  if (key === null || !m.blocks.length || m.blocks.some((b) => b[key] === undefined || b.words !== undefined)) return null;
  const others = new Set(m.blocks.map((b) => b[key]!));
  return others.size === 1 ? `${m.op === "ins" ? "split off" : "merged into"} ${msgLabel([...others][0]!)}` : null;
}

export function MessageView({
  m,
  label,
  side,
  emoji,
  src,
  onHistory,
}: RenderProps & { m: MessageDiff & { moved?: boolean }; label: string; onHistory?: () => void }): ReactNode {
  const sender = senderOn(m.sender, side);
  const badge = side === "both" ? [movedWhole(m) ?? OP_LABEL[m.op], m.moved ? "moved" : ""].filter(Boolean).join(", ") : "";
  const badgeOp = movedWhole(m) === null ? m.op : "moved";
  const icon = m.icon;
  return (
    <div className={`tpv-message tvv-message tvv-msg-${m.op}`} data-change={m.op !== "same" || m.moved || undefined}>
      <div className="tvv-msg-head">
        {icon !== null &&
          (/^https?:\/\//.test(icon) ? <img className="tpv-avatar" src={icon} alt="" /> : <Emoji name={icon.replace(/^:|:$/g, "")} emoji={emoji} />)}
        {sender !== null && <b className="tvv-sender">{sender}</b>}
        <span className="tvv-msg-label">{label}</span>
        {badge && <span className={`tvv-badge tvv-op-badge-${badgeOp}`}>{badge}</span>}
        {onHistory && (
          <button type="button" className="tpv-link tvv-history-btn" onClick={onHistory}>
            history
          </button>
        )}
      </div>
      <DiffBlocks m={m} side={side} emoji={emoji} src={src} />
    </div>
  );
}

/** A message diff's blocks, without its head (for drawing inside a message's own chrome, as `PlanView`'s thread does). */
export function DiffBlocks({ m, side, emoji, src }: RenderProps & { m: MessageDiff }): ReactNode {
  return (
    <>
      {m.blocks.map((b, i) => (
        <BlockDiffView key={i} block={b} side={side} emoji={emoji} src={src} />
      ))}
    </>
  );
}

function eventText(e: ThreadEvent): string {
  const v = (x: string | number | null) => (x === null ? "–" : typeof x === "number" ? String(x).padStart(2, "0") : x);
  switch (e.type) {
    case "rename":
      return `renamed from ${v(e.from)}`;
    case "renumber":
      return `moved ${v(e.from)} → ${v(e.to)}`;
    default:
      return `${e.type} ${v(e.from)} → ${v(e.to)}`;
  }
}

export function ThreadHead({ t }: { t: ThreadDiff }): ReactNode {
  const side = t.op === "del" ? t.before : t.after;
  const changed = t.op === "ins" || t.op === "del" || (t.events.length > 0 && t.messages.every((m) => m.op === "same" && !m.moved));
  return (
    <div className="tvv-thread-head" data-change={changed || undefined}>
      <span className="tvv-file">{side.file}</span>
      {t.op !== "same" && t.op !== "edit" && <span className={`tvv-badge tvv-op-badge-${t.op}`}>{OP_LABEL[t.op]}</span>}
      {side.state && <span className={`tvv-badge tvv-state tvv-state-${side.state}`}>{side.state}</span>}
      {side.target && <span className="tvv-target">→ {side.target}</span>}
      {t.events.map((e, i) => (
        <span key={i} className="tvv-event">
          {eventText(e)}
        </span>
      ))}
      {t.error && <span className="tvv-error-note">doesn't parse: {t.error}</span>}
    </div>
  );
}

/** The message's number on a side (1-based), for labels. */
/** A message's index in its thread: 0 is the root, n the nth reply (the CLI's plans and `status` count the same way). */
export const msgIndex = (m: AlignedMessage): number => m.b ?? m.a ?? 0;
/** How a message index reads, as in the CLI's plans: `[0]` is the root. */
export const msgLabel = (i: number): string => `[${i}]`;
