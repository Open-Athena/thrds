/**
 * `PlanView`'s `thread` view: a plan's messages as the threads they're in, drawn like Slack's thread pane (avatar,
 * name, the first message, the reply count, the replies), each changed message once with its change marked in place.
 * `mode` shows each thread as it is `now`, as `planned`, or `marked` (the default). Messages the plan doesn't change, and
 * those the filters leave out, are drawn plain and dimmed, as context; long runs of them collapse ("12 more replies").
 */
import { Suspense, useState, type ReactNode } from "react";
import { describeSender, senderChanged, writes, type PlannedAction, type RewriteContent, type RewriteOutcome } from "../rewrite.js";
import { Tip } from "../version-view/render.js";
import { RewriteDiff } from "./lazy-diff.js";
import type { PlanThread, ThreadItem } from "./order.js";
import { Avatar, SlackBody, type EmojiMap } from "./slack.js";

export type ThreadMode = "marked" | "now" | "planned";
export const THREAD_MODES: ThreadMode[] = ["marked", "now", "planned"];

/** A run of context replies this long or longer collapses to its first and last. */
const COLLAPSE_AT = 4;

export type RenderContent = (content: RewriteContent, side: "old" | "new", action: PlannedAction) => ReactNode | undefined;

/** A planned message's row state: its selection and last outcome. */
export interface ActionState {
  selectable: boolean;
  selected: boolean;
  onToggle: () => void;
  outcome?: RewriteOutcome;
  href?: string;
}

export interface PlanThreadProps {
  thread: PlanThread;
  mode: ThreadMode;
  /** Whether the filters show this action; the rest draw as context. */
  focused: (a: PlannedAction) => boolean;
  state: (a: PlannedAction) => ActionState;
  emoji?: EmojiMap;
  merge: number;
  pair: number;
  renderContent?: RenderContent;
  /** A channel's name (e.g. `#general`), shown in place of its ID. */
  channelName?: (id: string) => string | undefined;
}

/** One message as the thread shows it in a mode. `op`: the bar it gets; `removed`: drawn struck (a delete, marked). */
interface Drawn {
  item: ThreadItem;
  content: RewriteContent;
  side: "old" | "new";
  op: "same" | "edit" | "ins" | "del";
  removed: boolean;
  focus: boolean;
}

function drawn(item: ThreadItem, mode: ThreadMode, focused: (a: PlannedAction) => boolean): Drawn | null {
  const a = item.action;
  if (a === undefined) return { item, content: item.context, side: "old", op: "same", removed: false, focus: false };
  const focus = focused(a);
  const changes = a.kind === "edit" || a.kind === "repost";
  if (mode === "now") {
    if (a.old === null) return null;
    return { item, content: a.old, side: "old", op: changes ? "edit" : a.kind === "delete" ? "del" : "same", removed: false, focus };
  }
  if (a.kind === "delete") return mode === "planned" ? null : { item, content: a.old!, side: "old", op: "del", removed: true, focus };
  if (a.kind === "post") return { item, content: a.new!, side: "new", op: "ins", removed: false, focus };
  if (changes) return { item, content: a.new!, side: "new", op: "edit", removed: false, focus };
  return { item, content: a.old ?? a.new!, side: a.old === null ? "new" : "old", op: "same", removed: false, focus };
}

const TS = /^\d+(\.\d+)?$/;

/** A message's time, from its ts; a post has none yet. */
export function tsTime(ts: string): string {
  if (!TS.test(ts)) return "new";
  return new Date(Number(ts) * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const nameOf = (d: Drawn): string => d.content.sender.username ?? d.item.context?.name ?? "App";
const iconOf = (c: RewriteContent): string | null => c.sender.icon_url ?? c.sender.icon_emoji;

export function PlanThreadView({ thread, mode, focused, state, emoji, merge, pair, renderContent, channelName }: PlanThreadProps): ReactNode {
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const all = thread.items.map((i) => drawn(i, mode, focused)).filter((d): d is Drawn => d !== null);
  const isOp = (d: Drawn) => thread.root !== null && (d.item.action ?? d.item.context).ts === thread.root;
  const op = all[0] !== undefined && isOp(all[0]) ? all[0] : undefined;
  const replies = thread.root === null ? all : op === undefined ? all : all.slice(1);
  const count = replies.filter((d) => !d.removed).length;

  // Runs of context replies: long ones collapse to their first and last, until opened.
  const shown: (Drawn | { more: number; at: number })[] = [];
  for (let i = 0; i < replies.length; ) {
    if (replies[i]!.focus) {
      shown.push(replies[i]!);
      i++;
      continue;
    }
    let j = i;
    while (j < replies.length && !replies[j]!.focus) j++;
    if (j - i >= COLLAPSE_AT && !open.has(i)) shown.push(replies[i]!, { more: j - i - 2, at: i }, replies[j - 1]!);
    else shown.push(...replies.slice(i, j));
    i = j;
  }

  const name = channelName?.(thread.channel);
  const message = (d: Drawn, key: number | string) => (
    <ThreadMessage key={key} d={d} mode={mode} state={state} emoji={emoji} merge={merge} pair={pair} renderContent={renderContent} />
  );
  return (
    <div className="tvs-pane tpv-thread">
      <div className="tvs-head">
        <span className="tvs-title">{thread.root === null ? "Channel" : "Thread"}</span>
        <span className="tvs-channel">
          {name === undefined ? thread.channel : <Tip tip={thread.channel}>{name}</Tip>}
          {thread.root !== null && op === undefined && (
            <>
              {" · replies to a message from "}
              <Tip tip={thread.root}>{tsTime(thread.root)}</Tip>
            </>
          )}
        </span>
      </div>
      <div className="tvs-body">
        {op !== undefined && message(op, "op")}
        {thread.root !== null && op !== undefined && replies.length > 0 && (
          <div className="tvs-divider">
            <span>
              {count} {count === 1 ? "reply" : "replies"}
            </span>
          </div>
        )}
        {shown.map((d, i) =>
          "more" in d ? (
            <button key={`more-${d.at}`} type="button" className="tpv-link tpv-more" onClick={() => setOpen((s) => new Set([...s, d.at]))}>
              {d.more} more {d.more === 1 ? "reply" : "replies"}
            </button>
          ) : (
            message(d, i)
          ),
        )}
      </div>
    </div>
  );
}

function ThreadMessage({
  d,
  mode,
  state,
  emoji,
  merge,
  pair,
  renderContent,
}: { d: Drawn } & Pick<PlanThreadProps, "mode" | "state" | "emoji" | "merge" | "pair" | "renderContent">): ReactNode {
  const a = d.item.action;
  const ts = (a ?? d.item.context!).ts;
  const s = a !== undefined && d.focus ? state(a) : undefined;
  const name = nameOf(d);
  const time = s?.href === undefined ? tsTime(ts) : <a href={s.href} target="_blank" rel="noreferrer">{tsTime(ts)}</a>;
  const render = (c: RewriteContent, side: "old" | "new") => (a !== undefined ? renderContent?.(c, side, a) : undefined) ?? <SlackBody content={c} emoji={emoji} />;
  const marked = mode === "marked" && a !== undefined && a.old !== null && a.new !== null && writes(a);
  let body: ReactNode;
  if (marked && d.op === "edit") {
    const own = renderContent?.(a.old!, "old", a) !== undefined || renderContent?.(a.new!, "new", a) !== undefined;
    body = own ? (
      <>
        {render(a.new!, "new")}
        <details className="tpv-was">
          <summary>now</summary>
          {render(a.old!, "old")}
        </details>
      </>
    ) : (
      <Suspense fallback={<SlackBody content={a.new!} emoji={emoji} />}>
        <RewriteDiff action={a} view="inline" merge={merge} pair={pair} emoji={emoji} />
      </Suspense>
    );
  } else body = render(d.content, d.side);
  return (
    <div
      className={`tvs-msg${d.focus ? "" : " tpv-context"}`}
      data-op={d.op}
      data-kind={d.focus ? a?.kind : undefined}
      data-removed={d.removed || undefined}
    >
      <div className="tvs-gutter">
        <Avatar name={name} icon={iconOf(d.content)} emoji={emoji} />
      </div>
      <div className="tvs-content">
        <div className="tvs-meta">
          <span className="tvs-name">{name}</span>
          <Tip tip={ts}>
            <span className="tvs-time">{time}</span>
          </Tip>
          {a !== undefined && s !== undefined && (
            <>
              {s.selectable && <input type="checkbox" checked={s.selected} onChange={s.onToggle} aria-label={`Select ${a.ts}`} />}
              <span className={`tpv-badge tpv-kind-${a.kind}`}>{a.kind}</span>
              {a.reason !== null && <span className="tpv-reason">{a.reason}</span>}
              {s.outcome !== undefined && (
                <span className={`tpv-status tpv-status-${s.outcome.status}`}>
                  {s.outcome.status}
                  {s.outcome.new_ts !== undefined ? ` → ${s.outcome.new_ts}` : ""}
                  {s.outcome.error !== undefined ? `: ${s.outcome.error}` : ""}
                </span>
              )}
            </>
          )}
        </div>
        {marked && senderChanged(a) && (
          <div className="tpv-sender-change">
            sender: {describeSender(a.old!.sender)} → {describeSender(a.new!.sender)}
          </div>
        )}
        {marked && !sameFiles(a.old!, a.new!) && (
          <div className="tpv-sender-change">
            files: {a.old!.files.join(", ") || "none"} → {a.new!.files.join(", ") || "none"}
          </div>
        )}
        <div className="tvs-text">{body}</div>
      </div>
    </div>
  );
}

export const sameFiles = (a: RewriteContent, b: RewriteContent): boolean => a.files.length === b.files.length && a.files.every((f, i) => f === b.files[i]);
