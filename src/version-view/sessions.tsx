/**
 * `thrds ui`'s list page (`specs/done/viewer-editing.md`, Phase 4): every session under the directory it serves, from
 * `/api/sessions`, most recently active first, each with its kind, its threads and their states (or its one doc), and
 * opening in the version viewer at `/s/<path>/`. The server walks the directory in the background, so the list fills
 * in while it does; `rescan` walks it again.
 */
import { StrictMode, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { getJson } from "./data.js";
import { ago, when } from "./rail.js";
import { Tip } from "./render.js";
import { VERSION_VIEW_CSS } from "./style.js";

const { max } = Math;

export type ThreadState = "draft" | "ready" | "posted" | "dropped";

/** A Slack session's thread, as the list shows it. */
export interface SessionThread {
  /** Its `NN-slug.md`; `null` for one the state still has after its file went (a dropped thread). */
  file: string | null;
  slug: string;
  state: ThreadState;
  /** The staging-role remotes it's posted to, for review. */
  staged: string[];
  /** Where it was posted, once it was. */
  url: string | null;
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
  /** Its newest uncommitted session file, if any: the viewer's `local edits`. */
  edited: number | null;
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

const activity = (s: SessionSummary): number | null => (s.time === null && s.edited === null ? null : max(s.time ?? 0, s.edited ?? 0));

/** The sessions `filter` matches: each of its words in the session's path, kind, doc or a thread's slug (any case). */
export function filterSessions(sessions: SessionSummary[], filter: string): SessionSummary[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return sessions;
  return sessions.filter((s) => {
    const hay = [s.path, s.kind ?? "", s.doc ?? "", ...s.threads.map((t) => t.slug)].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

const STATE_TIPS: Record<ThreadState, string> = {
  draft: "A draft: not marked ready to post.",
  ready: "Ready: marked to post (by hand, or a 🟢 in Slack).",
  posted: "Posted at its target.",
  dropped: "Dropped without posting.",
};

function Thread({ t }: { t: SessionThread }): ReactNode {
  return (
    <li className={`tus-thread tus-${t.state}`}>
      <span className="tus-slug">{t.slug}</span>
      <Tip tip={STATE_TIPS[t.state]}>
        <span className="tus-state">{t.state}</span>
      </Tip>
      {t.staged.length > 0 && (
        <Tip tip={`In staging (${t.staged.join(", ")}): the draft is in Slack, to review.`}>
          <span className="tus-staged">staged</span>
        </Tip>
      )}
      {t.url !== null && (
        <Tip tip="Open it where it was posted">
          <a className="tus-out" href={t.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
            ↗
          </a>
        </Tip>
      )}
    </li>
  );
}

/** One session: its name (opening its viewer), kind, whether it has local edits, when it last changed, and its threads
 * (or doc), or why it can't open. */
export function SessionRow({ s }: { s: SessionSummary }): ReactNode {
  const href = sessionHref(s.path);
  const dir = s.path.includes("/") ? s.path.slice(0, s.path.lastIndexOf("/") + 1) : null;
  const at = activity(s);
  return (
    <li
      className={`tus-row${s.error === null ? "" : " tus-broken"}`}
      onClick={s.error === null ? () => location.assign(href) : undefined}
    >
      <div className="tus-top">
        {dir !== null && <span className="tus-dir">{dir}</span>}
        {s.error === null ? (
          <a className="tus-name" href={href} onClick={(e) => e.stopPropagation()}>
            {s.name}
          </a>
        ) : (
          <span className="tus-name">{s.name}</span>
        )}
        {s.kind !== null && <span className={`tus-kind tus-kind-${s.kind}`}>{s.kind}</span>}
        {s.edited !== null && (
          <Tip tip="Session files changed since the last commit: the viewer's `local edits`, for `push` to send (and commit).">
            <span className="tus-dirty">local edits</span>
          </Tip>
        )}
        <span className="tpv-spacer" />
        {at !== null && (
          <Tip tip={when(at)}>
            <span className="tus-when">{ago(at)}</span>
          </Tip>
        )}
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
.tus-kind-slack { color: var(--tpv-repost); }
.tus-kind-discord { color: var(--tpv-accent); }
.tus-kind-capture { color: var(--tpv-skip); }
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
.tus-staged { font-size: 11px; color: var(--tpv-repost); font-weight: 600; }
.tus-out { text-decoration: none; color: var(--tpv-accent); }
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
