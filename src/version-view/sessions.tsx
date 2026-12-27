/**
 * `thrds ui`'s list page (`specs/done/viewer-editing.md`, Phase 4): every session under the directory it serves, from
 * `/api/sessions`, most recently active first, each opening in the version viewer at `/s/<path>/`. A session shows its
 * platform's logo (linking to its thread there, or the channel its threads share), when it was last edited and pushed,
 * and its threads: each one's state and the places it's in (staging, prod), linked to its message there (or its one
 * doc). The server walks the directory in the background, so the list fills in while it does; `rescan` walks it again.
 */
import { StrictMode, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { getJson } from "./data.js";
import { ago, when } from "./rail.js";
import { LOGOS } from "./logos.js";
import { Tip } from "./render.js";
import { VERSION_VIEW_CSS } from "./style.js";

export type ThreadState = "draft" | "ready" | "posted" | "dropped";

/** A remote a thread is in (`thrds.ui._threads`). */
export interface Place {
  /** The remote's name (`staging`, `prod`, or a declared one), and its role. */
  remote: string;
  role: "staging" | "prod";
  /** Where it is: `self-DM` (the token owner's), `#name`, or a channel id thrds has no name for. */
  where: string;
  /** Its message there; `null` when thrds doesn't know the workspace's address. */
  url: string | null;
  /** When the remote last got a push (a promoted thread's: its promote), if thrds recorded one. */
  pushed: number | null;
}

/** A Slack session's thread, as the list shows it. */
export interface SessionThread {
  /** Its `NN-slug.md`; `null` for one the state still has after its file went (a dropped thread). */
  file: string | null;
  slug: string;
  state: ThreadState;
  /** Its file's newest commit. */
  changed: number | null;
  /** When its file changed since that commit, if it did. */
  edited: number | null;
  places: Place[];
}

/** Where a session's logo links, and what that is ("the thread in your self-DM"). */
export interface SessionLink {
  url: string;
  what: string;
}

/** One session (`thrds.ui.summary`). */
export interface SessionSummary {
  /** Its directory under the served one (its name, when it's that one): its viewer is at `/s/<path>/`. */
  path: string;
  name: string;
  /** Its platform (`slack`, `discord`, `bsky`, `mastodon`, `capture`); `null` when its state can't be read. */
  kind: string | null;
  /** Its newest commit. */
  time: number | null;
  /** Its newest commit to a thread file (or its doc). */
  changed: number | null;
  /** Its newest uncommitted session file, if any: the viewer's `local edits`. */
  edited: number | null;
  /** When each remote last got a push (`staging`, `prod`; a capture session's `gist`). */
  pushed: Record<string, number>;
  link: SessionLink | null;
  threads: SessionThread[];
  /** A one-doc session's doc (every kind but a Slack session's per-thread layout). */
  doc: string | null;
  /** Whether that doc is posted, where the state records it. */
  posted: boolean | null;
  /** Why it can't be opened: no git history, or a state file that doesn't parse. */
  error: string | null;
}

/** `GET /api/sessions`. */
export interface SessionList {
  /** The served directory (`~` for the home dir). */
  root: string;
  /** A walk is still finding sessions. */
  scanning: boolean;
  sessions: SessionSummary[];
}

/** Where a session's viewer is. */
export const sessionHref = (path: string): string => `/s/${path.split("/").map(encodeURIComponent).join("/")}/`;

/** The sessions `filter` matches: each of its words in the session's path, kind, doc, or a thread's slug or places
 * (any case). */
export function filterSessions(sessions: SessionSummary[], filter: string): SessionSummary[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return sessions;
  return sessions.filter((s) => {
    const threads = s.threads.flatMap((t) => [t.slug, ...t.places.map((p) => p.where)]);
    const hay = [s.path, s.kind ?? "", s.doc ?? "", ...threads].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

const STATE_TIPS: Record<ThreadState, string> = {
  draft: "A draft: not marked ready to post.",
  ready: "Ready: marked to post (by hand, or a 🟢 in Slack).",
  posted: "Posted at its target.",
  dropped: "Dropped without posting.",
};

const KIND_NAMES: Record<string, string> = { slack: "Slack", discord: "Discord", bsky: "Bluesky", mastodon: "Mastodon", capture: "A capture (gist only)" };

const stop = (e: { stopPropagation(): void }) => e.stopPropagation();

/** A session kind's logo (its name, for a kind without one). */
export function Logo({ kind }: { kind: string }): ReactNode {
  const logo = LOGOS[kind];
  if (logo === undefined) return <span className="tus-kind">{kind}</span>;
  return (
    <svg className={`tus-logo tus-logo-${kind}`} viewBox={logo.viewBox} role="img" aria-label={KIND_NAMES[kind] ?? kind}>
      <path d={logo.d} fill="currentColor" />
    </svg>
  );
}

/** A remote's name as a sentence starts it: the default ones', capitalized. */
const remoteName = (remote: string) => (remote === "staging" ? "Staging" : remote === "prod" ? "Prod" : remote);

const placeName = (where: string) => (where === "self-DM" ? "your self-DM" : where);

/** What a place's tip says: which remote, where, when it last got a push, and (without a link) why not. */
export function placeTip(p: Place): string {
  const pushed = p.pushed === null ? "" : ` Pushed ${ago(p.pushed)} (${when(p.pushed)}).`;
  const link = p.url === null ? " (No link: thrds doesn't know the workspace's address.)" : "";
  return `${remoteName(p.remote)}: ${placeName(p.where)}.${pushed}${link}`;
}

function PlaceLink({ p }: { p: Place }): ReactNode {
  const label = `${p.where}${p.url === null ? "" : " ↗"}`;
  return (
    <Tip tip={placeTip(p)}>
      {p.url === null ? (
        <span className={`tus-place tus-place-${p.role}`}>{label}</span>
      ) : (
        <a className={`tus-place tus-place-${p.role}`} href={p.url} target="_blank" rel="noreferrer" onClick={stop}>
          {label}
        </a>
      )}
    </Tip>
  );
}

/** What a thread's slug's tip says: when its file last changed. */
export function threadTip(t: SessionThread): string {
  if (t.edited !== null) return `Edited ${ago(t.edited)} (${when(t.edited)}), not committed yet.`;
  if (t.changed !== null) return `Last changed ${ago(t.changed)} (${when(t.changed)}).`;
  return t.file === null ? "No file: dropped." : "Not committed yet.";
}

function Thread({ t }: { t: SessionThread }): ReactNode {
  return (
    <li className={`tus-thread tus-${t.state}`}>
      <Tip tip={threadTip(t)}>
        <span className={`tus-slug${t.edited === null ? "" : " tus-slug-edited"}`}>{t.slug}</span>
      </Tip>
      <Tip tip={STATE_TIPS[t.state]}>
        <span className="tus-state">{t.state}</span>
      </Tip>
      {t.places.map((p) => (
        <PlaceLink key={p.remote} p={p} />
      ))}
    </li>
  );
}

/** The session's logo, linking where `link` says (its tip says what's there). */
function KindLogo({ s }: { s: SessionSummary }): ReactNode {
  if (s.kind === null) return null;
  const name = KIND_NAMES[s.kind] ?? s.kind;
  if (s.link === null) {
    return (
      <Tip tip={`${name} session`}>
        <span className="tus-logo-box">
          <Logo kind={s.kind} />
        </span>
      </Tip>
    );
  }
  return (
    <Tip tip={`${name}: open ${s.link.what}`}>
      <a className="tus-logo-box" href={s.link.url} target="_blank" rel="noreferrer" onClick={stop}>
        <Logo kind={s.kind} />
      </a>
    </Tip>
  );
}

/** The newest of `times`, and which key it is. */
function newest(times: Record<string, number>): [string, number] | null {
  const entries = Object.entries(times);
  return entries.length === 0 ? null : entries.reduce((a, b) => (b[1] > a[1] ? b : a));
}

/** When the session was last edited (uncommitted, else its newest commit to a thread file or doc) and last pushed
 * (any remote; each one's in the tip). */
function Times({ s }: { s: SessionSummary }): ReactNode {
  const edited = s.edited ?? s.changed;
  const pushed = newest(s.pushed);
  const pushTip = Object.entries(s.pushed)
    .sort((a, b) => b[1] - a[1])
    .map(([remote, t]) => `${remoteName(remote)}: ${ago(t)} (${when(t)})`)
    .join("; ");
  return (
    <span className="tus-times">
      {edited !== null && (
        <Tip tip={s.edited !== null ? `Edited ${when(s.edited)}, not committed yet.` : `Its threads last changed ${when(edited)}.`}>
          <span className="tus-when">edited {ago(edited)}</span>
        </Tip>
      )}
      {pushed !== null && (
        <Tip tip={`Last pushed: ${pushTip}.`}>
          <span className="tus-when">pushed {ago(pushed[1])}</span>
        </Tip>
      )}
    </span>
  );
}

/** One session: its name (opening its viewer), logo, whether it has local edits, when it was last edited and pushed,
 * and its threads (or doc), or why it can't open. */
export function SessionRow({ s }: { s: SessionSummary }): ReactNode {
  const href = sessionHref(s.path);
  const dir = s.path.includes("/") ? s.path.slice(0, s.path.lastIndexOf("/") + 1) : null;
  return (
    <li
      className={`tus-row${s.error === null ? "" : " tus-broken"}`}
      onClick={s.error === null ? () => location.assign(href) : undefined}
    >
      <div className="tus-top">
        {dir !== null && <span className="tus-dir">{dir}</span>}
        {s.error === null ? (
          <a className="tus-name" href={href} onClick={stop}>
            {s.name}
          </a>
        ) : (
          <span className="tus-name">{s.name}</span>
        )}
        <KindLogo s={s} />
        {s.edited !== null && (
          <Tip tip="Session files changed since the last commit: the viewer's `local edits`, for `push` to send (and commit).">
            <span className="tus-dirty">local edits</span>
          </Tip>
        )}
        <span className="tpv-spacer" />
        <Times s={s} />
      </div>
      {s.error !== null ? (
        <div className="tus-error">{s.error}</div>
      ) : s.doc !== null ? (
        <div className="tus-doc">
          {s.doc}
          {s.posted !== null && <span className={`tus-state${s.posted ? " tus-posted" : ""}`}>{s.posted ? "posted" : "not posted"}</span>}
        </div>
      ) : (
        s.threads.length > 0 && (
          <ul className="tus-threads">
            {s.threads.map((t) => (
              <Thread key={t.slug} t={t} />
            ))}
          </ul>
        )
      )}
    </li>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function Sessions(): ReactNode {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["sessions"],
    queryFn: () => getJson<SessionList>("/api/sessions"),
    refetchInterval: (query) => (query.state.data?.scanning ? 1000 : false),
    refetchOnWindowFocus: true,
  });
  const [filter, setFilter] = useState("");
  const filterRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (e.key === "/" && !typing) {
        e.preventDefault();
        filterRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const root = q.data?.root;
  useEffect(() => {
    if (root !== undefined) document.title = `Sessions: ${root}`;
  }, [root]);
  const shown = useMemo(() => filterSessions(q.data?.sessions ?? [], filter), [q.data, filter]);
  const rescan = async () => qc.setQueryData(["sessions"], await getJson<SessionList>("/api/sessions?rescan=1"));
  const data = q.data;
  return (
    <div className="tpv tus-app">
      <style>{VERSION_VIEW_CSS + SESSIONS_CSS}</style>
      <header className="tus-head">
        <h1>
          Sessions <span className="tus-root">under {root ?? "…"}</span>
        </h1>
        <span className="tus-count">
          {data === undefined
            ? ""
            : `${plural(data.sessions.length, "session")}${filter && shown.length !== data.sessions.length ? `, ${shown.length} shown` : ""}${data.scanning ? " · scanning…" : ""}`}
        </span>
        <div className="tus-tools">
          <input
            ref={filterRef}
            className="tvv-filter tus-filter"
            placeholder="Filter sessions (/)"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") (e.target as HTMLInputElement).blur();
            }}
          />
          <Tip tip="Walk the directory again, for sessions made (or removed) since">
            <button type="button" className="tpv-btn" disabled={data?.scanning ?? true} onClick={() => void rescan()}>
              rescan
            </button>
          </Tip>
        </div>
      </header>
      {q.error ? (
        <div className="tpv-error">{q.error.message}</div>
      ) : data === undefined ? (
        <div className="tpv-muted tus-empty">Loading…</div>
      ) : shown.length === 0 ? (
        <div className="tpv-muted tus-empty">
          {data.sessions.length > 0
            ? "No session matches the filter."
            : data.scanning
              ? `Looking for sessions under ${data.root}…`
              : `No sessions under ${data.root} (a session is a git repo with a thrds.yml).`}
        </div>
      ) : (
        <ul className="tus-list">
          {shown.map((s) => (
            <SessionRow key={s.path} s={s} />
          ))}
        </ul>
      )}
    </div>
  );
}

const SESSIONS_CSS = `
.tus-app { min-height: 100vh; box-sizing: border-box; padding: 12px 16px 32px; max-width: 980px; margin: 0 auto; }
.tus-head { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; padding-bottom: 10px; border-bottom: 1px solid var(--tpv-border); }
.tus-head h1 { margin: 0; font-size: 18px; }
.tus-root { font-weight: 400; color: var(--tpv-muted); font-size: 15px; }
.tus-count { font-size: 13px; color: var(--tpv-muted); }
.tus-tools { display: flex; gap: 8px; align-items: center; margin-left: auto; }
.tus-filter { width: 220px; }
.tus-empty { padding: 16px 0; }
.tus-list { list-style: none; margin: 0; padding: 0; }
.tus-row { padding: 9px 8px; border-bottom: 1px solid var(--tpv-border); cursor: pointer; display: flex; flex-direction: column; gap: 5px; }
.tus-row:hover { background: color-mix(in srgb, var(--tpv-accent) 6%, transparent); }
.tus-row.tus-broken { cursor: default; opacity: 0.75; }
.tus-row.tus-broken:hover { background: none; }
.tus-top { display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: baseline; }
.tus-dir { color: var(--tpv-muted); font-size: 13px; margin-right: -8px; overflow-wrap: anywhere; }
.tus-name { font-weight: 700; color: var(--tpv-fg); text-decoration: none; overflow-wrap: anywhere; }
a.tus-name:hover { text-decoration: underline; }
.tus-kind { font-size: 11px; font-weight: 600; padding: 0 6px; border-radius: 4px; border: 1px solid currentColor; color: var(--tpv-muted); }
.tus-logo-box { display: inline-flex; align-self: center; color: var(--tpv-muted); text-decoration: none; }
a.tus-logo-box:hover .tus-logo { opacity: 0.75; }
.tus-logo { height: 15px; width: auto; display: block; }
.tus-logo-slack { color: var(--tpv-repost); }
.tus-logo-discord { color: #5865f2; }
.tus-logo-bsky { color: #1185fe; }
.tus-logo-mastodon { color: #6364ff; }
.tus-logo-capture { color: var(--tpv-fg); }
.tus-times { display: inline-flex; gap: 10px; }
.tus-dirty { font-size: 11px; font-weight: 600; padding: 0 6px; border-radius: 999px; background: var(--tvx-edit); color: #ffffff; }
.tus-when { font-size: 12px; color: var(--tpv-muted); white-space: nowrap; }
.tus-error { font-size: 12px; color: var(--tpv-del-fg); }
.tus-doc { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; display: flex; gap: 6px; align-items: baseline; }
.tus-threads { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px 6px; }
.tus-thread { display: inline-flex; gap: 5px; align-items: baseline; font-size: 12px; padding: 1px 7px; border: 1px solid var(--tpv-border); border-radius: 999px; background: var(--tpv-panel); }
.tus-slug { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.tus-state { font-size: 11px; color: var(--tpv-muted); }
.tus-ready .tus-state { color: var(--tpv-post); font-weight: 600; }
.tus-posted .tus-state, .tus-state.tus-posted { color: var(--tpv-accent); font-weight: 600; }
.tus-dropped .tus-slug { text-decoration: line-through; color: var(--tpv-muted); }
.tus-slug-edited { color: var(--tvx-edit); }
.tus-place { font-size: 11px; font-weight: 600; text-decoration: none; white-space: nowrap; }
a.tus-place:hover { text-decoration: underline; }
.tus-place-staging { color: var(--tpv-repost); }
.tus-place-prod { color: var(--tpv-accent); }
@media (max-width: 640px) {
  .tus-app { padding: 8px 10px 24px; }
  .tus-tools { flex: 1 1 100%; }
  .tus-filter { flex: 1; width: auto; min-width: 0; }
}
`;

/** Render the list into `el`. */
export function mountSessions(el: HTMLElement): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });
  createRoot(el).render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <Sessions />
      </QueryClientProvider>
    </StrictMode>,
  );
}
