/**
 * The viewer's API responses (`thrds.versions_view`), computed from a `Session`: what the Python server returns for
 * `/api/revisions`, `/api/snapshot/<sha>`, `/api/messages/<sha>`, `/api/diff` and `/api/history`.
 */
import { parseBlocks } from "./blocks.js";
import type { Message } from "./diff.js";
import { emojize } from "./emoji.js";
import { messagePayload } from "./payload.js";
import { splitReactions } from "./reactions.js";
import type { Session } from "./session.js";

const EMOJI_NAME = /:([a-z0-9_+'-]+):/g;

/** The emoji `o` (a payload) names: `emoji` elements, and `:name:` in its text. */
function emojiNames(o: unknown, into: Set<string>): Set<string> {
  if (Array.isArray(o)) for (const v of o) emojiNames(v, into);
  else if (o !== null && typeof o === "object") {
    const d = o as Record<string, unknown>;
    if (d.type === "emoji" && typeof d.name === "string") into.add(d.name);
    for (const v of Object.values(d)) emojiNames(v, into);
  } else if (typeof o === "string") for (const m of o.matchAll(EMOJI_NAME)) into.add(m[1]!);
  return into;
}

/** `md` without its reactions line, and the reactions it lists; a line naming a non-emoji stays in the body. */
function reactionsOf(md: string): [string, string[]] {
  try {
    const [body, names] = splitReactions(md);
    return [body, names ?? []];
  } catch {
    return [md, []];
  }
}

export interface MessagesOptions {
  /** The session repo's git `user.name`, which the `slack` view shows on the session's own messages. */
  me?: string | null;
}

/** `/api/messages/<sha>`: the session message by message, for the `slack`, `source` and `blocks` views. */
export function messagesJson(session: Session, sha: string, opts: MessagesOptions = {}): Record<string, unknown> {
  const snap = session.snapshot(sha);
  const platform = session.state(sha).platform ?? null;
  const slack = platform === "slack";
  const names = new Set<string>();
  const threads = snap.threads.map((t) => {
    const messages = t.messages.map((m) => {
      const [body, reactions] = reactionsOf(m.md);
      const payload = slack && t.error === null ? messagePayload(body) : null;
      emojiNames(payload, names);
      for (const r of reactions) names.add(r.split("::")[0]!);
      return { md: m.md, sender: m.sender, icon: m.icon, ids: [...m.ids], reactions, payload };
    });
    return { slug: t.slug, file: t.file, state: t.state, target: t.target, messages };
  });
  const unicode: Record<string, string> = {};
  for (const n of [...names].filter((n) => !Object.hasOwn(snap.emoji, n)).sort()) {
    const c = emojize(n);
    if (c !== undefined) unicode[n] = c;
  }
  return { sha, platform, me: opts.me ?? null, emoji: { ...snap.emoji }, unicode, threads };
}

/** One step of a plan (`slck versions`' `/api/plan`, `thrds.plans`): `ts` the Slack message it acts on, `content`
 * what would be sent, `prior` what Slack has now (EDIT, DELETE). */
export interface RawPlanAction {
  type: "skip" | "edit" | "post" | "delete" | "react";
  index: number;
  ts: string | null;
  content: string | null;
  prior: string | null;
  add?: string[];
  remove?: string[];
}

/** What `push` (`kind: "push"`, every thread) or `promote` (one thread) would do, computed from the files at
 * `revision` (`WORKTREE`, with its `stamp`, or `HEAD`'s sha). */
export interface RawPlan {
  kind: "push" | "promote";
  remote: string;
  channel: string;
  revision: string | null;
  stamp: string | null;
  threads: { slug: string; file: string | null; ts: string | null; actions: RawPlanAction[] }[];
  deleted: { slug: string; ts: string | null }[];
  warnings: string[];
  notes: string[];
  /** What it would send, fingerprinted: a push from the page returns it, and the server sends only if it still holds. */
  digest?: string;
}

const ACTION_ORDER = ["delete", "skip", "edit", "post", "react"];

/**
 * A plan made drawable. Each action gets its sides as `messagesJson` gives messages (`a`: what Slack has, `b`: what
 * would be sent; `null` where there's none), and `diff`, the two diffed as `history` diffs a message's versions
 * (`null` for a REACT). Actions are in message order (the plan lists them in the order the sync runs them: deletes
 * first). Also, like `messagesJson`, the emoji the messages use: custom ones from the files at the plan's revision.
 */
export function planJson(session: Session, plan: RawPlan, opts: MessagesOptions = {}): Record<string, unknown> {
  const names = new Set<string>();
  const side = (md: string | null, ts: string | null) => {
    if (md === null) return null;
    const [body, reactions] = reactionsOf(md);
    const payload = messagePayload(body);
    emojiNames(payload, names);
    for (const r of reactions) names.add(r.split("::")[0]!);
    return { md, sender: null, icon: null, ids: ts === null ? [] : [`${plan.remote}:${ts}`], reactions, payload };
  };
  const msg = (md: string | null): Message | null => (md === null ? null : { md, blocks: parseBlocks(md), sender: null, icon: null, ids: [] });
  const threads = plan.threads.map((t) => ({
    ...t,
    actions: [...t.actions]
      .sort((x, y) => x.index - y.index || ACTION_ORDER.indexOf(x.type) - ACTION_ORDER.indexOf(y.type))
      .map((x) => {
        // A SKIP's message is the same on both sides.
        const before = x.type === "skip" ? x.content : x.prior;
        return {
          ...x,
          a: side(before, x.ts),
          b: side(x.content, x.ts),
          diff: x.type === "react" ? null : session.differ.messageDiff(msg(before), msg(x.content)),
        };
      }),
  }));
  let custom: Record<string, string> = {};
  if (plan.revision !== null && session.revisions().some((r) => r.sha === plan.revision)) custom = { ...session.snapshot(plan.revision).emoji };
  const unicode: Record<string, string> = {};
  for (const n of [...names].filter((n) => !Object.hasOwn(custom, n)).sort()) {
    const c = emojize(n);
    if (c !== undefined) unicode[n] = c;
  }
  return { ...plan, threads, me: opts.me ?? null, emoji: custom, unicode };
}

/** `/api/revisions`. */
export const revisionsJson = (session: Session) => ({ revisions: session.timeline(), users: session.userNames(), gist: session.gistRemote(), sync: session.sync() });

/** `/api/diff?a&b[&ws]`: `a` `null` (or empty) for `b`'s first parent. */
export const diffJson = (session: Session, a: string | null, b: string, ws = false) => session.diff(a || null, b, ws);

/** `/api/lines?b[&a]`. */
export const linesJson = (session: Session, a: string | null, b: string) => ({ files: session.lines(a || null, b) });
