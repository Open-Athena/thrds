/**
 * The viewer's API responses (`thrds.versions_view`), computed from a `Session`: what the Python server returns for
 * `/api/revisions`, `/api/snapshot/<sha>`, `/api/messages/<sha>`, `/api/diff` and `/api/history`.
 */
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

/** `/api/revisions`. */
export const revisionsJson = (session: Session) => ({ revisions: session.timeline() });

/** `/api/diff?a&b[&ws]`: `a` `null` (or empty) for `b`'s first parent. */
export const diffJson = (session: Session, a: string | null, b: string, ws = false) => session.diff(a || null, b, ws);

/** `/api/lines?b[&a]`. */
export const linesJson = (session: Session, a: string | null, b: string) => ({ files: session.lines(a || null, b) });
