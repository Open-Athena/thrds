/**
 * A rewrite plan's messages in Slack's order: each thread's first message, then its replies oldest first, whatever
 * order the plan lists them in. `PlanView` lists every view this way, and draws its `thread` view from `planThreads`.
 */
import type { PlannedAction, RewriteContent } from "../rewrite.js";

/** One of a thread's other messages, drawn as context around the plan's (`PlanView`'s `context`). `channel`: default,
 *  the channel of the plan's messages in the same thread. */
export interface ContextMessage extends RewriteContent {
  ts: string;
  thread_ts?: string | null;
  channel?: string;
  /** Its sender's name, for a message the app didn't post (default: its `sender.username`, else the app's). */
  name?: string;
}

export type ThreadItem = { action: PlannedAction; context?: undefined } | { context: ContextMessage; action?: undefined };

/** A thread (`root`: its first message's ts), or a run of a channel's top-level messages with no replies (`root`:
 *  null), in Slack's order. */
export interface PlanThread {
  channel: string;
  root: string | null;
  items: ThreadItem[];
}

const TS = /^(\d+)\.(\d+)$/;

/** Slack ts order; a non-ts (a `post`'s key: it has no ts until posted) after every ts, as Slack will place it. */
export function tsCompare(a: string, b: string): number {
  const x = TS.exec(a);
  const y = TS.exec(b);
  if (x === null || y === null) return (x === null ? 1 : 0) - (y === null ? 1 : 0);
  return Number(x[1]) - Number(y[1]) || Number(x[2]!.padEnd(6, "0")) - Number(y[2]!.padEnd(6, "0"));
}

const tsOf = (i: ThreadItem): string => (i.action ?? i.context).ts;
const threadOf = (i: ThreadItem): string | null => (i.action ? i.action.thread_ts : (i.context.thread_ts ?? null));

/** The plan's actions and context messages, grouped as Slack shows them. A context message the plan also has is left
 *  out (the plan's copy shows). A thread's posts follow its other messages, in the plan's order. */
export function planThreads(actions: readonly PlannedAction[], context: readonly ContextMessage[] = []): PlanThread[] {
  const channelOfRoot = new Map<string, string>();
  for (const a of actions) channelOfRoot.set(a.thread_ts ?? a.ts, a.channel);
  const planned = new Set(actions.map((a) => a.ts));
  const items: (ThreadItem & { channel: string })[] = [
    ...actions.map((action) => ({ action, channel: action.channel })),
    ...context
      .filter((c) => !planned.has(c.ts))
      .map((c) => ({ context: c, channel: c.channel ?? channelOfRoot.get(c.thread_ts ?? c.ts) ?? actions[0]?.channel ?? "" })),
  ];
  const units = new Map<string, { channel: string; root: string; items: ThreadItem[] }>();
  for (const it of items) {
    const root = threadOf(it) ?? tsOf(it);
    const k = `${it.channel}\u0000${root}`;
    const u = units.get(k) ?? units.set(k, { channel: it.channel, root, items: [] }).get(k)!;
    u.items.push(it.action ? { action: it.action } : { context: it.context });
  }
  const sorted = [...units.values()].sort((u, v) => tsCompare(u.root, v.root) || u.channel.localeCompare(v.channel));
  const out: PlanThread[] = [];
  for (const u of sorted) {
    // Stable: posts (no ts) keep the plan's order among themselves.
    u.items.sort((i, j) => Number(threadOf(i) !== null) - Number(threadOf(j) !== null) || tsCompare(tsOf(i), tsOf(j)));
    const replies = u.items.some((i) => threadOf(i) !== null);
    const prev = out[out.length - 1];
    if (!replies && prev !== undefined && prev.root === null && prev.channel === u.channel) prev.items.push(...u.items);
    else out.push({ channel: u.channel, root: replies ? u.root : null, items: u.items });
  }
  return out;
}

/** The plan's actions in Slack's order (`planThreads`, flattened). */
export const slackOrder = (actions: readonly PlannedAction[]): PlannedAction[] =>
  planThreads(actions).flatMap((t) => t.items.flatMap((i) => (i.action ? [i.action] : [])));
