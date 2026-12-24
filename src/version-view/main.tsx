/**
 * The version viewer (`slck versions` serves it; the hosted site mounts it over a gist): a session's timeline on the left (a drawer on phones), the diff between
 * two revisions in the main pane (`mode`: `rendered`, `split` or `lines`), and one message's history on the right. A
 * revision draws in one of four `view`s: `compact` (`render.tsx`), or `slack`, `source`, `blocks` (`views.tsx`). All
 * state is in the URL (`?a&b&t&m&mode&view&ws&merge&pair`); without `b` it follows the newest revision, so the page
 * keeps up while an agent commits. Locally, the newest can be the working tree (`WORKTREE`, labeled `uncommitted`):
 * what `push` is about to send. `merge` and `pair` also persist in localStorage. Where the data comes from is the
 * caller's `Api` (`data.ts`), passed to `mount`: `local.tsx` is the entry `slck versions` serves. There, the bar's
 * `plan…` menu shows what `push` or `promote` would do (`plan.tsx`) in place of the diff, until closed.
 */
import { StrictMode, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { boolParam, enumParam, optIntParam, stringParam, useUrlStates } from "use-prms";
import { HotkeysProvider, ShortcutsModal, useActions } from "use-kbd";
import "use-kbd/styles.css";
import { MentionNames, type EmojiMap, type UserNames } from "../plan-view/slack.js";
import { revLabel, WORKTREE } from "../versions/index.js";
import { PAIR_DEFAULT, type Api } from "./data.js";
import { PlanPane } from "./plan.js";
import { itemShows, MERGE_DEFAULT, MergeAt, MessageView, msgIndex, msgLabel, ThreadHead, Tip, type ImageSrc } from "./render.js";
import { VERSION_VIEW_CSS } from "./style.js";
import { sideData, Views, type Blob } from "./views.js";
import {
  MODES,
  VIEWS,
  type AlignedMessage,
  type HistoryVersion,
  type Mode,
  type PlanTarget,
  type PushOutcome,
  type Revision,
  type Side,
  type SnapshotDiff,
  type ThreadDiff,
  type View,
} from "./types.js";

const { floor, max, min } = Math;

const PARAMS = {
  a: stringParam(),
  b: stringParam(),
  t: stringParam(),
  m: optIntParam,
  mode: enumParam<Mode>("rendered", MODES),
  view: enumParam<View>("compact", VIEWS),
  ws: boolParam,
  merge: stringParam(),
  pair: stringParam(),
};

/** Set once, by `mount`. */
let api: Api;

/** `merge` choices: percent, or `never` (an edited line always shows old above new). */
const MERGES = ["50", "60", "70", "80", "90", "never"];
/** `pair` choices, percent; 50 pairs nothing an edit wouldn't already. */
const PAIRS = ["10", "20", "30", "40", "50"];
const THRESHOLDS_KEY = "thrds-versions-thresholds";

interface Stored {
  merge?: string;
  pair?: string;
}

function readStored(): Stored {
  try {
    return JSON.parse(localStorage.getItem(THRESHOLDS_KEY) ?? "{}") as Stored;
  } catch {
    return {};
  }
}

const pct = (x: number) => String(Math.round(x * 100));
/** `merge` as `MergeAt` takes it: a ratio, or `Infinity` for never. */
const mergeAt = (v: string) => (v === "never" ? Infinity : Number(v) / 100);

function ago(time: number): string {
  const s = max(0, Date.now() / 1000 - time);
  if (s < 60) return `${floor(s)}s ago`;
  if (s < 3600) return `${floor(s / 60)}m ago`;
  if (s < 86400) return `${floor(s / 3600)}h ago`;
  return `${floor(s / 86400)}d ago`;
}

const when = (time: number) => new Date(time * 1000).toLocaleString();

/** The first line of a commit message. */
const subject = (message: string) => message.split("\n", 1)[0];

export function Rail({
  revisions,
  session,
  b,
  base,
  filter,
  setFilter,
  filterRef,
  onSelect,
}: {
  revisions: Revision[];
  session: string;
  b: string | undefined;
  base: string | undefined;
  filter: string;
  setFilter: (f: string) => void;
  filterRef: React.RefObject<HTMLInputElement | null>;
  onSelect: (r: Revision, shift: boolean) => void;
}): ReactNode {
  const selected = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [b]);
  return (
    <nav className="tvv-rail">
      <div className="tvv-rail-head">
        <div className="tvv-session">{session}</div>
        <input
          ref={filterRef}
          className="tvv-filter"
          placeholder="Filter revisions (/)"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") (e.target as HTMLInputElement).blur();
          }}
        />
        <div className="tvv-hint">
          click: compare with parent · shift-click: compare from · <kbd>?</kbd> keys
        </div>
      </div>
      <ul className="tvv-revs" role="listbox">
        {revisions.map((r) => (
          <li
            key={r.sha}
            ref={r.sha === b ? selected : undefined}
            className="tvv-rev"
            role="option"
            aria-selected={r.sha === b}
            data-base={r.sha === base || undefined}
            data-kind={r.kind}
            data-worktree={r.sha === WORKTREE || undefined}
            onClick={(e: MouseEvent) => onSelect(r, e.shiftKey)}
          >
            <div className="tvv-rev-top">
              <span className="tvv-sha">{revLabel(r.sha)}</span>
              <Tip tip={when(r.time)}>
                <span>{ago(r.time)}</span>
              </Tip>
              <span className={`tvv-kind tvv-kind-${r.kind}`}>{r.kind}</span>
              {r.refs.map((ref) => (
                <span key={ref} className={`tvv-ref tvv-ref-${ref.replace(/[^\w-]/g, "_")}`}>
                  {ref}
                </span>
              ))}
            </div>
            <div className="tvv-rev-msg">{subject(r.message)}</div>
            <div className="tvv-rev-summary">{r.summary}</div>
          </li>
        ))}
      </ul>
    </nav>
  );
}

interface ViewProps {
  d: SnapshotDiff;
  emoji: EmojiMap;
  src: ImageSrc;
  onHistory: (slug: string, index: number) => void;
}

/** An unchanged thread shows its OP until expanded: the messages to show, and the toggle. */
function useCollapsed(t: ThreadDiff): [AlignedMessage[], ReactNode] {
  const [expanded, setExpanded] = useState(false);
  const quiet = t.op === "same" && t.messages.every((m) => m.op === "same" && !m.moved);
  const shown = quiet && !expanded ? t.messages.slice(0, 1) : t.messages;
  const hidden = t.messages.length - shown.length;
  const toggle = quiet && t.messages.length > 1 && (
    <button type="button" className="tpv-link tvv-expand" onClick={() => setExpanded(!expanded)}>
      {expanded ? "collapse" : `${hidden} more message${hidden === 1 ? "" : "s"}, unchanged`}
    </button>
  );
  return [shown, toggle];
}

function RenderedThread({ t, emoji, src, onHistory }: Omit<ViewProps, "d"> & { t: ThreadDiff }): ReactNode {
  const [shown, toggle] = useCollapsed(t);
  return (
    <section id={`thread-${t.slug}`} className={`tvv-thread tvv-thread-${t.op}`}>
      <ThreadHead t={t} />
      <div className="tvv-messages">
        {shown.map((m, i) => (
          <MessageView
            key={i}
            m={m}
            label={msgLabel(msgIndex(m))}
            side="both"
            emoji={emoji}
            src={src}
            onHistory={m.b === null ? undefined : () => onHistory(t.slug, m.b!)}
          />
        ))}
        {toggle}
      </div>
    </section>
  );
}

function Rendered({ d, ...rest }: ViewProps): ReactNode {
  return (
    <>
      {d.threads.map((t) => (
        <RenderedThread key={`${t.slug}:${d.a}:${d.b}`} t={t} {...rest} />
      ))}
    </>
  );
}

function SplitCell({ m, side, ...rest }: Omit<ViewProps, "d" | "onHistory"> & { m: AlignedMessage; side: Side; onHistory?: () => void }): ReactNode {
  const present = side === "a" ? m.a !== null : m.b !== null;
  if (!present || !itemShows(m.op, side)) return <div className="tvv-split-cell tvv-split-empty" />;
  const label = `${msgLabel(side === "a" ? m.a! : m.b!)}${m.moved ? ", moved" : ""}`;
  return (
    <div className="tvv-split-cell">
      <MessageView m={m} label={label} side={side} {...rest} />
    </div>
  );
}

function SplitThread({ d, t, onHistory, ...rest }: ViewProps & { t: ThreadDiff }): ReactNode {
  const [shown, toggle] = useCollapsed(t);
  return (
    <section id={`thread-${t.slug}`} className={`tvv-thread tvv-thread-${t.op}`}>
      <ThreadHead t={t} />
      <div className="tvv-split-head">
        <span>{revLabel(d.a)} (before)</span>
        <span>{revLabel(d.b)} (after)</span>
      </div>
      <div className="tvv-split">
        {shown.map((m, i) => (
          <div key={i} className="tvv-split-row" data-change={m.op !== "same" || m.moved || undefined}>
            <SplitCell m={m} side="a" {...rest} />
            <SplitCell m={m} side="b" onHistory={m.b === null ? undefined : () => onHistory(t.slug, m.b!)} {...rest} />
          </div>
        ))}
        {toggle}
      </div>
    </section>
  );
}

function Split({ d, ...rest }: ViewProps): ReactNode {
  return (
    <>
      {d.threads.map((t) => (
        <SplitThread key={`${t.slug}:${d.a}:${d.b}`} d={d} t={t} {...rest} />
      ))}
    </>
  );
}

function patchClass(line: string): string {
  if (line.startsWith("@@")) return "tvv-p-hunk";
  if (/^(diff |index |similarity |rename |new file|deleted file|--- |\+\+\+ )/.test(line)) return "tvv-p-meta";
  if (line.startsWith("+")) return "tvv-p-add";
  if (line.startsWith("-")) return "tvv-p-del";
  return "";
}

function Lines({ a, b }: { a: string; b: string }): ReactNode {
  const q = useQuery({
    queryKey: ["lines", a, b],
    queryFn: () => api.lines(a, b),
    staleTime: Infinity,
  });
  if (q.error) return <div className="tpv-error">{q.error.message}</div>;
  if (!q.data) return <div className="tpv-muted">Loading…</div>;
  if (q.data.files.length === 0) return <div className="tpv-empty">No file changes.</div>;
  return (
    <>
      {q.data.files.map((f, i) => (
        <section key={i} className="tvv-file-diff">
          <div className="tvv-file-name">{f.a === f.b ? f.b : `${f.a ?? "/dev/null"} → ${f.b ?? "/dev/null"}`}</div>
          <pre className="tvv-patch">
            {f.patch
              .replace(/\n$/, "")
              .split("\n")
              .map((line, j) => (
                <span key={j} className={patchClass(line)}>
                  {line || " "}
                </span>
              ))}
          </pre>
        </section>
      ))}
    </>
  );
}

function History({
  b,
  slug,
  index,
  pair,
  emoji,
  src,
  onClose,
  onSelect,
}: {
  b: string;
  slug: string;
  index: number;
  pair: number;
  emoji: EmojiMap;
  src: (sha: string) => ImageSrc;
  onClose: () => void;
  onSelect: (v: HistoryVersion) => void;
}): ReactNode {
  const q = useQuery({
    queryKey: ["history", b, slug, index, pair],
    queryFn: () => api.history(b, slug, index, pair),
    staleTime: Infinity,
  });
  return (
    <aside className="tvv-history">
      <div className="tvv-history-head">
        <span>
          {slug} {msgLabel(index)}: history
        </span>
        <span className="tpv-spacer" />
        <button type="button" className="tpv-btn" onClick={onClose}>
          close
        </button>
      </div>
      {q.error && <div className="tpv-error">{q.error.message}</div>}
      {q.data &&
        [...q.data.versions].reverse().map((v) => (
          <div key={v.sha} className="tvv-version">
            <div className="tvv-version-head">
              <button type="button" className="tpv-link tvv-sha" onClick={() => onSelect(v)}>
                {revLabel(v.sha)}
              </button>
              <Tip tip={when(v.time)}>
                <span>{ago(v.time)}</span>
              </Tip>
              <span className={`tvv-kind tvv-kind-${v.kind}`}>{v.kind}</span>
              <span>{subject(v.message)}</span>
            </div>
            <MessageView m={v.diff} label={`${v.slug} ${msgLabel(v.index)}`} side="both" emoji={emoji} src={src(v.sha)} />
          </div>
        ))}
    </aside>
  );
}

const STOPS: Record<Mode, string> = {
  rendered: ".tvv-message[data-change], .tvv-thread-head[data-change]",
  split: ".tvv-split-row[data-change], .tvv-thread-head[data-change]",
  lines: ".tvv-p-hunk",
};
/** Change stops in the `slack`, `source` and `blocks` views, in either mode. */
const VIEW_STOPS = ".tvs-msg[data-change], .tvx-card[data-change]:not(.tvx-row .tvx-card), .tvx-row[data-change], .tvv-thread-head[data-change]";

const blob: Blob = (sha, file) => api.blobUrl(sha, file);


function App(): ReactNode {
  const { values, setValues } = useUrlStates(PARAMS);
  const { a, b, t, m, mode, view, ws } = values;
  const [stored, setStored] = useState(readStored);
  const merge = values.merge ?? stored.merge ?? pct(MERGE_DEFAULT);
  const pair = Number(values.pair ?? stored.pair ?? pct(PAIR_DEFAULT)) / 100;
  const setThreshold = (key: keyof Stored, v: string) => {
    setValues({ [key]: v });
    const next = { ...stored, [key]: v };
    setStored(next);
    localStorage.setItem(THRESHOLDS_KEY, JSON.stringify(next));
  };
  const [filter, setFilter] = useState("");
  const [drawer, setDrawer] = useState(false);
  const filterRef = useRef<HTMLInputElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const stop = useRef(-1);

  const revs = useQuery({
    queryKey: ["revisions", pair],
    queryFn: () => api.revisions(pair),
    refetchInterval: 2000,
  });
  const revisions = revs.data?.revisions ?? [];
  const session = revs.data?.session ?? "";
  const users = useMemo<UserNames>(() => revs.data?.users ?? {}, [revs.data?.users]);
  useEffect(() => {
    if (session) document.title = `Versions: ${session}`;
  }, [session]);

  // Without `b`, follow the newest revision; a `b` of `WORKTREE` with none (committed, or reverted) means `HEAD`.
  const wt = revisions[0]?.sha === WORKTREE ? revisions[0] : undefined;
  const bSha = b === undefined || (b === WORKTREE && !wt && revs.data) ? revisions[0]?.sha : b;
  // `WORKTREE`'s files change under one sha, so the queries keyed by it (kept forever, like every sha's) go stale on
  // an edit: drop them when its `stamp` moves.
  const client = useQueryClient();
  const stamp = wt?.stamp;
  useEffect(() => {
    if (stamp !== undefined) void client.invalidateQueries({ predicate: (q) => q.queryKey.includes(WORKTREE) });
  }, [client, stamp]);
  // Plans: what the server can plan (no token, no plans), and the one asked for, only when asked (Slack calls).
  const newest = revisions[0];
  const caps = useQuery({
    queryKey: ["plan-caps", newest?.sha, newest?.stamp],
    queryFn: () => api.plans!.caps(),
    enabled: api.plans !== undefined && newest !== undefined,
    staleTime: Infinity,
    retry: false,
  });
  const [planTarget, setPlanTarget] = useState<PlanTarget | null>(null);
  const plan = useQuery({
    queryKey: ["plan", planTarget?.remote, planTarget?.slug ?? "", pair],
    queryFn: () => api.plans!.plan(planTarget!, pair),
    enabled: planTarget !== null,
    staleTime: Infinity,
    retry: false,
  });
  const planStale = plan.data !== undefined && (plan.data.revision !== newest?.sha || (plan.data.stamp ?? undefined) !== newest?.stamp);
  const planKey = planTarget === null ? "" : planTarget.slug === undefined ? `push:${planTarget.remote}` : `promote:${planTarget.slug}`;
  // A push from the page (self-DM staging only): sent, it's re-planned (nothing left, if all went out); refused as
  // stale, the fresh plan it came back with replaces the one shown.
  const [pushOutcome, setPushOutcome] = useState<PushOutcome | null>(null);
  const push = useMutation({
    mutationFn: ({ target, digest }: { target: PlanTarget; digest: string }) => api.plans!.push(target, digest, pair),
    onSuccess: (out, { target }) => {
      setPushOutcome(out);
      if (out.kind === "stale") client.setQueryData(["plan", target.remote, target.slug ?? "", pair], out.plan);
      else void plan.refetch();
    },
    onError: (e) => setPushOutcome({ kind: "failed", error: e.message, lines: [] }),
  });
  const canSend = planTarget !== null && planTarget.slug === undefined && (caps.data?.send ?? []).includes(planTarget.remote);
  const choosePlan = (key: string) => {
    const [kind, name] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    setPushOutcome(null);
    setPlanTarget(key === "" ? null : kind === "push" ? { remote: name } : { remote: "prod", slug: name });
  };
  const diff = useQuery({
    queryKey: ["diff", a ?? "", bSha, ws, pair],
    queryFn: () => api.diff(a, bSha!, ws, pair),
    enabled: bSha !== undefined,
    staleTime: Infinity,
    placeholderData: (prev) => prev,
  });
  const d = diff.data;
  const drawn = view !== "compact" && mode !== "lines";
  const msgsA = useQuery({ queryKey: ["messages", d?.a], queryFn: () => api.messages(d!.a), enabled: drawn && d !== undefined, staleTime: Infinity });
  const msgsB = useQuery({ queryKey: ["messages", d?.b], queryFn: () => api.messages(d!.b), enabled: drawn && d !== undefined, staleTime: Infinity });

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return revisions;
    return revisions.filter((r) => [r.sha, r.message, r.summary, r.kind, ...r.refs].some((s) => s.toLowerCase().includes(f)));
  }, [revisions, filter]);

  const emoji = useMemo<EmojiMap>(
    () => Object.fromEntries(Object.entries(d?.emoji ?? {}).map(([name, e]) => [name, api.blobUrl(e.sha, e.file)])),
    [d],
  );
  const srcAt =
    (sha: string): ImageSrc =>
    (ref) =>
      /^https?:\/\//.test(ref.url) ? ref.url : api.blobUrl(sha, ref.url);
  const src: ImageSrc = (ref, which) => srcAt(which === "a" ? (d?.a ?? "") : (d?.b ?? ""))(ref, which);

  const select = (r: Revision, shift: boolean) => {
    setDrawer(false);
    if (!shift || bSha === undefined) return setValues({ b: r.sha, a: undefined, m: null });
    const idx = (sha: string) => revisions.findIndex((x) => x.sha === sha);
    // Shift-click picks the other end; the older one is A.
    if (idx(r.sha) > idx(bSha)) setValues({ a: r.sha, b: bSha });
    else if (r.sha !== bSha) setValues({ a: bSha, b: r.sha });
  };
  const step = (by: number) => {
    if (shown.length === 0) return;
    const at = shown.findIndex((r) => r.sha === bSha);
    const next = shown[min(shown.length - 1, max(0, at + by))];
    if (next) setValues({ b: next.sha, a: undefined, m: null });
  };
  const change = (by: number) => {
    const els = [...(mainRef.current?.querySelectorAll<HTMLElement>(drawn ? VIEW_STOPS : STOPS[mode]) ?? [])];
    if (els.length === 0) return;
    els.forEach((el) => el.classList.remove("tvv-current"));
    stop.current = (((stop.current + by) % els.length) + els.length) % els.length;
    const el = els[stop.current];
    if (!el) return;
    el.classList.add("tvv-current");
    el.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  useEffect(() => {
    stop.current = -1;
  }, [d, mode, view]);
  // `t` alone scrolls to that thread.
  useEffect(() => {
    if (t && d) document.getElementById(`thread-${t}`)?.scrollIntoView({ block: "start" });
  }, [t, d]);

  useActions({
    "rev:older": { label: "Older revision", group: "Revisions", defaultBindings: ["j", "down"], handler: () => step(1) },
    "rev:newer": { label: "Newer revision", group: "Revisions", defaultBindings: ["k", "up"], handler: () => step(-1) },
    "rev:filter": { label: "Filter revisions", group: "Revisions", defaultBindings: ["/"], handler: () => filterRef.current?.focus() },
    "rev:head": { label: "Follow HEAD", group: "Revisions", defaultBindings: ["h"], handler: () => setValues({ a: undefined, b: undefined, m: null }) },
    "change:next": { label: "Next change", group: "Diff", defaultBindings: ["n"], handler: () => change(1) },
    "change:prev": { label: "Previous change", group: "Diff", defaultBindings: ["p"], handler: () => change(-1) },
    "diff:ws": { label: "Toggle whitespace changes", group: "Diff", defaultBindings: ["w"], handler: () => setValues({ ws: !ws }) },
    "mode:rendered": { label: "Rendered", group: "Mode", defaultBindings: ["1"], handler: () => setValues({ mode: "rendered" }) },
    "mode:split": { label: "Side by side", group: "Mode", defaultBindings: ["2"], handler: () => setValues({ mode: "split" }) },
    "mode:lines": { label: "Line diff", group: "Mode", defaultBindings: ["3"], handler: () => setValues({ mode: "lines" }) },
    "view:next": {
      label: "Next view (compact, slack, source, blocks)",
      group: "View",
      defaultBindings: ["v"],
      handler: () => setValues({ view: VIEWS[(VIEWS.indexOf(view) + 1) % VIEWS.length] }),
    },
    "history:close": {
      label: "Close message history, or the plan",
      group: "Diff",
      defaultBindings: ["escape"],
      handler: () => {
        setValues({ t: undefined, m: null });
        choosePlan("");
      },
    },
  });

  const bRev = revisions.find((r) => r.sha === d?.b);
  const history = t !== undefined && m !== null && bSha !== undefined;
  const props: ViewProps | undefined = d && { d, emoji, src, onHistory: (slug, index) => setValues({ t: slug, m: index }) };

  return (
    <MergeAt.Provider value={mergeAt(merge)}>
      <MentionNames.Provider value={users}>
        <div className={`tpv tvv-app${history ? " tvv-with-history" : ""}${drawer ? " tvv-drawer-open" : ""}`}>
          <style>{VERSION_VIEW_CSS}</style>
          <Rail
            revisions={shown}
            session={session}
            b={bSha}
            base={d?.a}
            filter={filter}
            setFilter={setFilter}
            filterRef={filterRef}
            onSelect={select}
          />
          <main ref={mainRef} className="tvv-main">
            <div className="tvv-bar">
              <button type="button" className="tvv-mode tvv-drawer-btn" aria-pressed={drawer} onClick={() => setDrawer(!drawer)}>
                ☰ revisions
              </button>
              <span className="tvv-range">
                {d ? (
                  <>
                    <code>{revLabel(d.a)}</code>..<code>{revLabel(d.b)}</code>
                    {b === undefined && <span className="tvv-ref tvv-ref-HEAD">following {bSha === WORKTREE ? "working tree" : "HEAD"}</span>}
                    {bRev && <> {subject(bRev.message)}</>}
                  </>
                ) : (
                  "…"
                )}
              </span>
              <span className="tpv-spacer" />
              <label className="tvv-hint">
                <input type="checkbox" checked={ws} onChange={() => setValues({ ws: !ws })} /> whitespace
              </label>
              <Tip tip="An edited line whose old and new words are at least this similar draws as one line, removed words struck through; below it, old above new. One column only.">
                <label className="tvv-hint">
                  merge ≥{" "}
                  <select value={merge} disabled={mode !== "rendered"} onChange={(e) => setThreshold("merge", e.target.value)}>
                    {MERGES.map((x) => (
                      <option key={x} value={x}>
                        {x === "never" ? "never" : `${x}%`}
                      </option>
                    ))}
                  </select>
                </label>
              </Tip>
              <Tip tip="A removed line and an added one at least this similar get their changed words highlighted; below it, each is all red or all green.">
                <label className="tvv-hint">
                  pair ≥{" "}
                  <select value={pct(pair)} disabled={mode === "lines"} onChange={(e) => setThreshold("pair", e.target.value)}>
                    {PAIRS.map((x) => (
                      <option key={x} value={x}>{`${x}%`}</option>
                    ))}
                  </select>
                </label>
              </Tip>
              <span className="tvv-modes">
                {MODES.map((x, i) => (
                  <Tip key={x} tip={`${i + 1}`}>
                    <button type="button" className="tvv-mode" aria-pressed={mode === x} onClick={() => setValues({ mode: x })}>
                      {x}
                    </button>
                  </Tip>
                ))}
              </span>
              <span className="tvv-modes">
                {VIEWS.map((x) => (
                  <Tip key={x} tip={mode === "lines" ? "lines diffs the files, in every view" : "v cycles views"}>
                    <button type="button" className="tvv-mode" aria-pressed={view === x} disabled={mode === "lines"} onClick={() => setValues({ view: x })}>
                      {x}
                    </button>
                  </Tip>
                ))}
              </span>
              {caps.data && (caps.data.push.length > 0 || caps.data.promote.length > 0) && (
                <Tip tip="What push or promote would do now: a dry run against Slack (read-only), asked for once; refresh to ask again.">
                  <select className="tvv-plan-select" value={planKey} onChange={(e) => choosePlan(e.target.value)}>
                    <option value="">plan…</option>
                    {caps.data.push.map((r) => (
                      <option key={`push:${r}`} value={`push:${r}`}>{`push → ${r}`}</option>
                    ))}
                    {caps.data.promote.map((slug) => (
                      <option key={`promote:${slug}`} value={`promote:${slug}`}>{`promote ${slug}`}</option>
                    ))}
                  </select>
                </Tip>
              )}
              {d && <span className="tvv-summary">{d.summary}</span>}
            </div>
            {revs.error && <div className="tpv-error">{revs.error.message}</div>}
            {diff.error && <div className="tpv-error">{diff.error.message}</div>}
            {(msgsA.error ?? msgsB.error) && <div className="tpv-error">{(msgsA.error ?? msgsB.error)!.message}</div>}
            {planTarget !== null ? (
              plan.error ? (
                <div className="tpv-error">
                  {plan.error.message}{" "}
                  <button type="button" className="tpv-btn" onClick={() => choosePlan("")}>
                    close
                  </button>
                </div>
              ) : plan.data ? (
                <PlanPane
                  plan={plan.data}
                  view={view}
                  stale={planStale}
                  fetching={plan.isFetching}
                  blob={blob}
                  src={srcAt(plan.data.revision ?? "")}
                  onRefresh={() => {
                    setPushOutcome(null);
                    void plan.refetch();
                  }}
                  onClose={() => choosePlan("")}
                  send={
                    canSend && plan.data.digest !== undefined
                      ? { onSend: () => push.mutate({ target: planTarget, digest: plan.data!.digest! }), sending: push.isPending, outcome: pushOutcome }
                      : undefined
                  }
                />
              ) : (
                <div className="tpv-muted">Planning (a dry run against Slack)…</div>
              )
            ) : !props ? (
              <div className="tpv-muted">Loading…</div>
            ) : mode === "lines" ? (
              <Lines a={props.d.a} b={props.d.b} />
            ) : view !== "compact" ? (
              msgsA.data && msgsB.data ? (
                <Views d={props.d} view={view} split={mode === "split"} a={sideData(msgsA.data, blob)} b={sideData(msgsB.data, blob)} blob={blob} />
              ) : (
                <div className="tpv-muted">Loading…</div>
              )
            ) : mode === "split" ? (
              <Split {...props} />
            ) : (
              <Rendered {...props} />
            )}
          </main>
          {history && (
            <History
              b={bSha}
              slug={t}
              index={m}
              pair={pair}
              emoji={emoji}
              src={srcAt}
              onClose={() => setValues({ t: undefined, m: null })}
              onSelect={(v) => setValues({ b: v.sha, a: undefined, t: v.slug, m: v.index })}
            />
          )}
        </div>
      </MentionNames.Provider>
    </MergeAt.Provider>
  );
}

/** Render the viewer into `el`, reading through `source`. */
export function mount(source: Api, el: HTMLElement = document.getElementById("root")!): void {
  api = source;
  const client = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });
  createRoot(el).render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <HotkeysProvider config={{ storageKey: "thrds-versions-kbd" }}>
          <App />
          <ShortcutsModal />
        </HotkeysProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
