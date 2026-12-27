/**
 * The version viewer's rail: the session's versions, newest first, each said in words (`specs/done/viewer-rail-legibility.md`):
 * a badge for what happened (sent to Slack, pulled from it, a local edit, …), its time, a title (the action and what
 * changed: "Sent to staging: [1] edited, [3] added"), the commit's own subject when someone wrote one, and the first
 * change's words. Bookkeeping versions (no message changed) hide until shown. Every badge says what it means on hover.
 * The head says where Slack and the gist mirror stand: "staging matches", "staging differs: [1] edited", "gist: 2
 * versions behind".
 */
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import type { Changes, MessageChange, Snippet } from "../versions/changes.js";
import { EMPTY_TREE, revLabel, WORKTREE, type Sync } from "../versions/session.js";
import { Discard } from "./edit.js";
import { msgLabel, Tip } from "./render.js";
import type { Revision } from "./types.js";

const { floor, max } = Math;

export function ago(time: number): string {
  const s = max(0, Date.now() / 1000 - time);
  if (s < 60) return `${floor(s)}s ago`;
  if (s < 3600) return `${floor(s / 60)}m ago`;
  if (s < 86400) return `${floor(s / 3600)}h ago`;
  return `${floor(s / 86400)}d ago`;
}

export const when = (time: number): string => new Date(time * 1000).toLocaleString();

/** The first line of a commit message. */
export const subject = (message: string): string => message.split("\n", 1)[0]!;

/** What a version is, in words: its `badge`, the `action` its title starts with, and the badge's `tip`. */
export interface KindInfo {
  badge: string;
  action: string;
  tip: string;
}

const TARGET_RE = /^thrds: (?:push|pull|fetch) ([\w-]+)/;
const PROMOTE_RE = /^thrds: promote \S+ → (\S+)/;

/** A sync target, for a tip: where its messages are. */
const where = (target: string): string =>
  target === "staging" ? "staging (where drafts wait before they're posted: your self-DM, or a private channel)" : target === "prod" ? "the threads' channels" : target;

export function kindInfo(r: Pick<Revision, "sha" | "kind" | "message">): KindInfo {
  if (r.sha === WORKTREE) {
    return {
      badge: "local edits",
      action: "Local edits",
      tip: "Changes to the draft's files since the newest version, not yet committed. Push commits them and sends them to Slack.",
    };
  }
  const target = TARGET_RE.exec(r.message)?.[1] ?? "Slack";
  switch (r.kind) {
    case "push":
      return { badge: `to Slack · ${target}`, action: `Sent to ${target}`, tip: `Sent to Slack: this version's messages were posted or edited in ${where(target)}.` };
    case "pull":
      return { badge: `from Slack · ${target}`, action: "Pulled from Slack", tip: `Read back from ${where(target)}: what changed there since the last push or pull (edits, replies).` };
    case "fetch":
      return { badge: "Slack record", action: "Recorded Slack's state", tip: "A record of what Slack showed, kept beside the draft; it changes nothing in it." };
    case "edit":
      return { badge: "local edit", action: "Edited", tip: "A change to the draft's files, made here (by you or an agent), not by a thrds command." };
    case "init":
      return { badge: "created", action: "Created", tip: "The session was created." };
    case "migrate":
      return { badge: "reorganized", action: "Split into thread files", tip: "The draft became one file per thread; its messages are unchanged." };
    case "promote": {
      const to = PROMOTE_RE.exec(r.message)?.[1];
      return { badge: "posted", action: to === undefined ? "Posted" : `Posted to ${to}`, tip: "A thread was posted from the draft to its channel." };
    }
    case "adopt":
      return { badge: "adopted", action: "Adopted from Slack", tip: "An existing Slack thread was taken into the session." };
    case "reorder":
      return { badge: "reordered", action: "Reordered threads", tip: "The threads' order changed." };
    case "drop":
      return { badge: "dropped", action: "Dropped a thread", tip: "A thread was dropped from the session." };
    case "reopen":
      return { badge: "reopened", action: "Reopened a thread", tip: "A thread was reopened for editing." };
    case "archive":
      return { badge: "archived", action: "Archived", tip: "The session's messages were removed from Slack." };
    case "capture":
      return { badge: "captured", action: "Captured", tip: "A conversation was captured into the session." };
    default:
      return { badge: "thrds", action: subject(r.message), tip: "A thrds command." };
  }
}

const OPS: Record<MessageChange["op"], string> = {
  edit: "edited",
  rewrite: "rewritten",
  ins: "added",
  del: "removed",
  moved: "moved",
  split: "split off",
  merged: "merged into",
};

const opText = (m: MessageChange): string => (m.other === undefined ? OPS[m.op] : `${OPS[m.op]} ${msgLabel(m.other)}`);
/** A title lists this many changes, then counts the rest. */
const MAX_PARTS = 3;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What changed, in words: "[1] edited, [3] added", each message prefixed by its thread when more than one changed. */
export function changeList(c: Changes): string {
  if (c.added.length && !c.messages.length && !c.removed.length && !c.renamed.length && !c.reordered.length) {
    const n = c.added.reduce((s, a) => s + a.messages, 0);
    return c.added.length === 1 ? plural(n, "message") : `${plural(c.added.length, "thread")}, ${plural(n, "message")}`;
  }
  const slugs = new Set([...c.messages.map((m) => m.slug), ...c.added.map((a) => a.slug), ...c.removed, ...c.renamed.map((x) => x.to), ...c.reordered]);
  const multi = slugs.size > 1;
  const parts = [
    ...c.messages.map((m) => `${multi ? `${m.slug} ` : ""}${msgLabel(m.index)} ${opText(m)}`),
    ...c.added.map((a) => `new thread ${a.slug} (${plural(a.messages, "message")})`),
    ...c.removed.map((slug) => `thread ${slug} removed`),
    ...c.renamed.map((x) => `${x.from} renamed to ${x.to}`),
    ...(c.reordered.length ? ["threads reordered"] : []),
  ];
  const rest = parts.length - MAX_PARTS;
  return rest > 0 ? `${parts.slice(0, MAX_PARTS).join(", ")}, +${rest} more` : parts.join(", ");
}

/** Kinds that are events in Slack (or of the session): shown even when they changed no message. */
const EVENTS = new Set(["push", "pull", "promote", "adopt", "archive", "drop", "reopen", "capture"]);

/** A version that changed no message and isn't an event: hidden from the rail until asked for. Records of Slack's
 * state (`fetch`) are too: the pull that merged them says what they brought. */
export const isBookkeeping = (r: Revision): boolean =>
  r.sha !== WORKTREE && (r.kind === "fetch" || (r.changes?.bookkeeping === true && !EVENTS.has(r.kind)));

/** A version's title: what happened, and what changed. */
export function revTitle(r: Revision): string {
  const { action } = kindInfo(r);
  const c = r.changes;
  if (c === undefined) return `${action}: ${r.summary}`;
  if (r.sha === WORKTREE && c.wsOnly) return "Whitespace only";
  if (c.bookkeeping) {
    if (c.wsOnly) return `${action} — whitespace only`;
    if (r.kind === "push") return `${action}: nothing new`;
    // A pull that only recorded what Slack showed (message ids, names) says why it's there.
    if (r.kind === "pull") return `${action}: no message changes`;
    if (EVENTS.has(r.kind)) return action;
    return r.summary === "no content changes" ? `${action} — no message changes` : `${action} — ${r.summary}`;
  }
  const created = c.added.length && !c.messages.length && !c.removed.length && !c.renamed.length && !c.reordered.length;
  if (created && (r.kind === "edit" || r.kind === "init" || r.kind === "capture")) return `Draft created: ${changeList(c)}`;
  return `${action}: ${changeList(c)}`;
}

/** What a version's diff in the main pane is against, in words, when it's the one the rail picks. */
export const baseWords = (r: Revision): string =>
  r.since === EMPTY_TREE ? "nothing (the first push sent it all)" : r.since !== undefined ? `the last sync with ${TARGET_RE.exec(r.message)?.[1] ?? "Slack"}` : "the version before";

const REF_TIPS: Record<string, string> = {
  staging: "What staging (your self-DM, or a private channel) showed when thrds last pushed or pulled it.",
  prod: "What the threads' channels showed when thrds last pushed or pulled them.",
};

/** A version's refs, in words: where its content is. `HEAD` (the newest commit is the top) and `upstream` (`pull`'s
 * merge base) say nothing a reader needs. */
export function refBadges(refs: string[], gist: string | null | undefined): { ref: string; label: string; tip: string }[] {
  return refs
    .filter((ref) => ref !== "HEAD" && ref !== "upstream")
    .map((ref) =>
      Object.hasOwn(REF_TIPS, ref)
        ? { ref, label: `in ${ref}`, tip: REF_TIPS[ref]! }
        : gist && ref.startsWith(`${gist}/`)
          ? { ref, label: "gist ✓", tip: "The gist mirror (the session's shared link) has this version." }
          : { ref, label: ref, tip: "A git branch or tag pointing at this version." },
    );
}

function SnippetView({ s }: { s: Snippet }): ReactNode {
  return (
    <div className="tvv-rev-snippet">
      “{s.before}
      {s.op === "ins" ? <ins className="tvv-ins">{s.text}</ins> : <del className="tvv-del">{s.text}</del>}
      {s.after}”
    </div>
  );
}

const HOLDS_WORDS = {
  staging: ["Staging (your self-DM, or a private channel)", "the drafts", "a push to staging"],
  prod: ["The threads' channels", "the posted threads", "a push to prod"],
} as const;

/** The rail head's sync line, item by item: how each tracking remote's last-seen state compares with the newest
 * version, and how far behind the gist mirror is (nothing when it has the newest commit: its entry says so). */
export function syncItems(sync: Sync): { label: string; tip: string; differs: boolean }[] {
  const out = sync.remotes.map(({ name, time, changes }) => {
    const [who, what, push] = HOLDS_WORDS[name];
    const seen = `as thrds last saw it change (${when(time)})`;
    if (changes.wsOnly) {
      return { label: `${name}: spacing differs`, tip: `${who} showed ${what} with different spacing (a trailing space, say) and nothing else changed, ${seen}.`, differs: true };
    }
    return changes.bookkeeping
      ? { label: `${name} matches`, tip: `${who} shows ${what} as they are here, ${seen}.`, differs: false }
      : { label: `${name} differs: ${changeList(changes)}`, tip: `${who} showed ${what} differently, ${seen}: ${push} would send these changes.`, differs: true };
  });
  const g = sync.gist;
  if (g !== null && g.behind !== 0) {
    out.push(
      g.behind === null
        ? { label: "gist: not in this history", tip: `The gist mirror's branch (${g.ref}) isn't on this history's line: it has commits this copy hasn't, or this copy was rewritten.`, differs: true }
        : { label: `gist: ${plural(g.behind, "version")} behind`, tip: `The gist mirror (the session's shared link, ${g.ref}) has an older version, ${plural(g.behind, "commit")} back.`, differs: true },
    );
  }
  return out;
}

export function Rail({
  revisions,
  session,
  home,
  b,
  base,
  gist,
  sync,
  hidden,
  showAll,
  setShowAll,
  filter,
  setFilter,
  filterRef,
  onSelect,
}: {
  revisions: Revision[];
  session: string;
  /** The list of sessions this is one of (`thrds ui`), to link back to. */
  home?: string;
  b: string | undefined;
  base: string | undefined;
  /** The gist mirror's git remote (`Revisions.gist`). */
  gist?: string | null;
  /** Where Slack and the gist mirror stand (`Revisions.sync`). */
  sync?: Sync;
  /** How many bookkeeping versions `revisions` leaves out. */
  hidden: number;
  showAll: boolean;
  setShowAll: (all: boolean) => void;
  filter: string;
  setFilter: (f: string) => void;
  filterRef: React.RefObject<HTMLInputElement | null>;
  onSelect: (r: Revision, shift: boolean) => void;
}): ReactNode {
  const selected = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [b]);
  const bookkeepingTip = "Versions that changed no message: the session's state or layout, records of what Slack showed.";
  return (
    <nav className="tvv-rail">
      <div className="tvv-rail-head">
        {home !== undefined && (
          <a className="tvv-home" href={home}>
            ← sessions
          </a>
        )}
        <div className="tvv-session">{session}</div>
        <input
          ref={filterRef}
          className="tvv-filter"
          placeholder="Filter versions (/)"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") (e.target as HTMLInputElement).blur();
          }}
        />
        <div className="tvv-hint">
          Click a version to see what it changed; shift-click another to compare the two. <kbd>?</kbd> keys
        </div>
        {sync !== undefined && syncItems(sync).length > 0 && (
          <div className="tvv-hint tvv-sync">
            {syncItems(sync).map((x, i) => (
              <span key={x.label}>
                {i > 0 && " · "}
                <Tip tip={x.tip}>
                  <span className={x.differs ? "tvv-sync-differs" : "tvv-sync-ok"}>{x.label}</span>
                </Tip>
              </span>
            ))}
          </div>
        )}
        {(hidden > 0 || showAll) && (
          <div className="tvv-hint tvv-bookkeeping">
            <Tip tip={bookkeepingTip}>
              <span>{showAll ? "Showing bookkeeping versions" : `${plural(hidden, "bookkeeping version")} hidden`}</span>
            </Tip>
            {" · "}
            <button type="button" className="tpv-link" onClick={() => setShowAll(!showAll)}>
              {showAll ? "hide" : "show"}
            </button>
          </div>
        )}
      </div>
      <ul className="tvv-revs" role="listbox">
        {revisions.map((r) => {
          const k = kindInfo(r);
          const own = r.sha !== WORKTREE && !/^thrds:/.test(r.message) && subject(r.message).trim() !== "";
          return (
            <li
              key={r.sha}
              ref={r.sha === b ? selected : undefined}
              className="tvv-rev"
              role="option"
              aria-selected={r.sha === b}
              data-base={r.sha === base || undefined}
              data-kind={r.kind}
              data-worktree={r.sha === WORKTREE || undefined}
              data-ws-only={r.changes?.wsOnly || undefined}
              data-bookkeeping={isBookkeeping(r) || undefined}
              onClick={(e: MouseEvent) => onSelect(r, e.shiftKey)}
            >
              <div className="tvv-rev-top">
                <Tip tip={k.tip}>
                  <span className={`tvv-kind tvv-kind-${r.sha === WORKTREE ? "worktree" : r.kind}`}>{k.badge}</span>
                </Tip>
                <Tip tip={when(r.time)}>
                  <span className="tvv-time">{ago(r.time)}</span>
                </Tip>
                {refBadges(r.refs, gist).map((x) => (
                  <Tip key={x.ref} tip={x.tip}>
                    <span className={`tvv-ref tvv-ref-${x.ref.replace(/[^\w-]/g, "_")}`}>{x.label}</span>
                  </Tip>
                ))}
                {r.sha === WORKTREE && <Discard />}
              </div>
              <Tip
                tip={
                  <>
                    <code>{revLabel(r.sha)}</code> {subject(r.message)}
                    {r.since !== undefined && <> · against {baseWords(r)}</>}
                  </>
                }
              >
                <span className="tvv-rev-title">{revTitle(r)}</span>
              </Tip>
              {own && <div className="tvv-rev-subject">{subject(r.message)}</div>}
              {r.changes?.snippet && <SnippetView s={r.changes.snippet} />}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
