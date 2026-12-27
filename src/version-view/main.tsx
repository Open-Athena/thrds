/**
 * The version viewer (`slck versions` serves it; the hosted site mounts it over a gist): a session's timeline on the left (a drawer on phones), the diff between
 * two revisions in the main pane (`mode`: `rendered`, `split` or `lines`), and one message's history on the right. A
 * revision draws in one of four `view`s: `compact` (`render.tsx`), or `slack`, `source`, `blocks` (`views.tsx`). All
 * state is in the URL (`?a&b&t&m&mode&view&ws&merge&pair`); without `b` it follows the newest revision, so the page
 * keeps up while an agent commits. Locally, the newest can be the working tree (`WORKTREE`, labeled `uncommitted`):
 * what `push` is about to send. `merge` and `pair` also persist in localStorage. Where the data comes from is the
 * caller's `Api` (`data.ts`), passed to `mount`: `local.tsx` is the entry `slck versions` serves. There, the bar's
 * `plan…` menu shows what `push` or `promote` would do (`plan.tsx`) in place of the diff, until closed, and the newest
 * version's messages can be edited in place (`edit.tsx`).
 */
import { StrictMode, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { boolParam, enumParam, optIntParam, stringParam, useUrlStates } from "use-prms";
import { HotkeysProvider, ShortcutsModal, useActions } from "use-kbd";
import "use-kbd/styles.css";
import { MentionNames, type EmojiMap, type UserNames } from "../plan-view/slack.js";
import { changesOf, DEFAULTS, Differ, EMPTY_TREE, parseBlocks, revLabel, WORKTREE } from "../versions/index.js";
import { MERGE_TIP, MERGES, mergeAt, PAIR_DEFAULT, PAIR_TIP, PAIRS, pct } from "../plan-view/thresholds.js";
import type { Api } from "./data.js";
import { EditContext, Editable, NoticeView, useEditor, type Preview } from "./edit.js";
import { PlanPane } from "./plan.js";
import { ago, baseWords, changeList, isBookkeeping, kindInfo, Rail, revTitle, subject, when } from "./rail.js";
import { DiffBlocks, itemShows, MERGE_DEFAULT, MergeAt, MessageView, msgIndex, msgLabel, ThreadHead, Tip, type ImageSrc } from "./render.js";
import { VERSION_VIEW_CSS } from "./style.js";
import { sideData, Views, type Blob } from "./views.js";
import {
  MODES,
  VIEWS,
  type AlignedMessage,
  type HistoryVersion,
  type MessageDiff,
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
  /** Show bookkeeping versions in the rail. */
  all: boolParam,
};

/** Set once, by `mount`. */
let api: Api;
/** Set once, by `mount`. */
let homeHref: string | undefined;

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

/** A version, in the header: its action and time, its sha and subject on hover. */
function RevName({ rev, sha }: { rev: Revision | undefined; sha: string }): ReactNode {
  if (rev === undefined) return <code>{revLabel(sha)}</code>;
  return (
    <span>
      <Tip
        tip={
          <>
            <code>{revLabel(rev.sha)}</code> {subject(rev.message)}
          </>
        }
      >
        <strong>{kindInfo(rev).action}</strong>
      </Tip>
      ,{" "}
      <Tip tip={when(rev.time)}>
        <span>{ago(rev.time)}</span>
      </Tip>
    </span>
  );
}

interface ViewProps {
  d: SnapshotDiff;
  emoji: EmojiMap;
  src: ImageSrc;
  onHistory: (slug: string, index: number) => void;
  /** A draft message drawn as this view draws one, for the editor (`edit.tsx`). */
  preview: Preview;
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

function RenderedThread({ t, emoji, src, onHistory, preview }: Omit<ViewProps, "d"> & { t: ThreadDiff }): ReactNode {
  const [shown, toggle] = useCollapsed(t);
  return (
    <section id={`thread-${t.slug}`} className={`tvv-thread tvv-thread-${t.op}`}>
      <ThreadHead t={t} />
      <div className="tvv-messages">
        {shown.map((m, i) => (
          <Editable key={i} file={t.op === "del" ? undefined : t.after.file} index={m.b} preview={preview}>
            <MessageView
              m={m}
              label={msgLabel(msgIndex(m))}
              side="both"
              emoji={emoji}
              src={src}
              onHistory={m.b === null ? undefined : () => onHistory(t.slug, m.b!)}
            />
          </Editable>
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
              <Tip tip={kindInfo(v).tip}>
                <span className={`tvv-kind tvv-kind-${v.kind}`}>{kindInfo(v).badge}</span>
              </Tip>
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
  const { a, b, t, m, mode, view, ws, all } = values;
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
  // Following the newest, a push is compared with what it's titled against: the last sync with its target.
  const aSha = a ?? (b === undefined ? revisions[0]?.since : undefined);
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
    queryKey: ["diff", aSha ?? "", bSha, ws, pair],
    queryFn: () => api.diff(aSha, bSha!, ws, pair),
    enabled: bSha !== undefined,
    staleTime: Infinity,
    placeholderData: (prev) => prev,
  });
  const d = diff.data;
  const drawn = view !== "compact" && mode !== "lines";
  const msgsA = useQuery({ queryKey: ["messages", d?.a], queryFn: () => api.messages(d!.a), enabled: drawn && d !== undefined, staleTime: Infinity });
  const msgsB = useQuery({ queryKey: ["messages", d?.b], queryFn: () => api.messages(d!.b), enabled: drawn && d !== undefined, staleTime: Infinity });

  // Editing (locally, where the server allows writes): the newest version, in `rendered` mode's `compact` and `slack`
  // views, once the pane shows the files the page last read (not while it catches up with a change).
  const editAllowed = useQuery({
    queryKey: ["edit-allowed"],
    queryFn: () => api.edits!.allowed(),
    enabled: api.edits !== undefined,
    staleTime: Infinity,
    retry: false,
  });
  const editFiles = api.edits?.files() ?? null;
  const settled =
    editAllowed.data === true && newest !== undefined && editFiles !== null && editFiles.sha === newest.sha && editFiles.stamp === newest.stamp;
  const live =
    settled &&
    mode === "rendered" &&
    (view === "compact" || view === "slack") &&
    planTarget === null &&
    d !== undefined &&
    d.b === newest.sha &&
    !diff.isFetching &&
    !diff.isPlaceholderData &&
    (view === "compact" || (msgsB.data?.sha === d.b && !msgsB.isFetching));
  const editor = useEditor(api.edits, editFiles, settled, live, async () => {
    await revs.refetch();
  });

  // Bookkeeping versions hide unless asked for (`all`), or picked (`a`, `b`).
  const listed = (r: Revision) => all || !isBookkeeping(r) || r.sha === bSha || r.sha === aSha;
  const hidden = revisions.filter((r) => !listed(r)).length;
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const matches = (r: Revision) => [r.sha, r.message, r.summary, r.kind, revTitle(r), kindInfo(r).badge, ...r.refs].some((s) => s.toLowerCase().includes(f));
    return revisions.filter((r) => listed(r) && (!f || matches(r)));
  }, [revisions, filter, all, bSha, aSha]);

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
    if (!shift || bSha === undefined) return setValues({ b: r.sha, a: r.since, m: null });
    const idx = (sha: string) => revisions.findIndex((x) => x.sha === sha);
    // Shift-click picks the other end; the older one is A.
    if (idx(r.sha) > idx(bSha)) setValues({ a: r.sha, b: bSha });
    else if (r.sha !== bSha) setValues({ a: bSha, b: r.sha });
  };
  const step = (by: number) => {
    if (shown.length === 0) return;
    const at = shown.findIndex((r) => r.sha === bSha);
    const next = shown[min(shown.length - 1, max(0, at + by))];
    if (next) setValues({ b: next.sha, a: next.since, m: null });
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
    "rev:head": { label: "Follow the newest version", group: "Revisions", defaultBindings: ["h"], handler: () => setValues({ a: undefined, b: undefined, m: null }) },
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
    "edit:open": {
      label: "Edit the current message (the newest version, rendered)",
      group: "Diff",
      defaultBindings: ["e"],
      handler: () => {
        const el = mainRef.current?.querySelector<HTMLElement>(".tvv-current")?.closest<HTMLElement>("[data-edit-file]");
        if (editor === null || !el || el.dataset.canEdit === undefined) return;
        editor.start(el.dataset.editFile!, Number(el.dataset.editIndex));
      },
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
  /** Whether the main pane shows the comparison the rail picks for `b` (what its entry's title describes). */
  const railPick = bRev !== undefined && d !== undefined && d.a === (bRev.since ?? bRev.parent);
  const rangeChanges = useMemo(() => {
    if (d === undefined) return "";
    const c = changesOf(d as unknown as Parameters<typeof changesOf>[0], users);
    return c.bookkeeping ? d.summary : changeList(c);
  }, [d, users]);
  const history = t !== undefined && m !== null && bSha !== undefined;
  // The editor's preview in `compact`: the draft against the message as it is, drawn as this view draws a change.
  const compactPreview: Preview = (md, open) => {
    const msg = (text: string) => ({ md: text, blocks: parseBlocks(text), sender: null, icon: null, ids: [] });
    const m = new Differ({ ...DEFAULTS, pair }).messageDiff(open.insert ? null : msg(open.body), msg(md)) as unknown as MessageDiff;
    return <DiffBlocks m={m} side="both" emoji={emoji} src={srcAt(d?.b ?? "")} />;
  };
  const props: ViewProps | undefined = d && { d, emoji, src, onHistory: (slug, index) => setValues({ t: slug, m: index }), preview: compactPreview };

  return (
    <MergeAt.Provider value={mergeAt(merge)}>
      <MentionNames.Provider value={users}>
        <EditContext.Provider value={editor}>
        <div className={`tpv tvv-app${history ? " tvv-with-history" : ""}${drawer ? " tvv-drawer-open" : ""}`}>
          <style>{VERSION_VIEW_CSS}</style>
          <Rail
            revisions={shown}
            session={session}
            home={homeHref}
            b={bSha}
            base={d?.a}
            gist={revs.data?.gist}
            sync={revs.data?.sync}
            hidden={hidden}
            showAll={all}
            setShowAll={(x) => setValues({ all: x })}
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
                    <RevName rev={bRev} sha={d.b} />
                    <span className="tpv-muted">vs.</span>
                    {railPick ? (
                      <span>{baseWords(bRev)}</span>
                    ) : d.a === EMPTY_TREE ? (
                      <span>nothing</span>
                    ) : (
                      <RevName rev={revisions.find((r) => r.sha === d.a)} sha={d.a} />
                    )}
                    {b === undefined && (
                      <Tip tip="New versions show here as they land; pick one in the list to stay on it.">
                        <span className="tvv-ref tvv-following">following the newest</span>
                      </Tip>
                    )}
                  </>
                ) : (
                  "…"
                )}
              </span>
              <span className="tpv-spacer" />
              <label className="tvv-hint">
                <input type="checkbox" checked={ws} onChange={() => setValues({ ws: !ws })} /> whitespace
              </label>
              <Tip tip={MERGE_TIP}>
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
              <Tip tip={PAIR_TIP}>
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
              {/* What a comparison changed; the rail's entry already says it for the comparison the rail picked. */}
              {d && !railPick && <span className="tvv-summary">{rangeChanges}</span>}
            </div>
            {revs.error && <div className="tpv-error">{revs.error.message}</div>}
            {diff.error && <div className="tpv-error">{diff.error.message}</div>}
            {(msgsA.error ?? msgsB.error) && <div className="tpv-error">{(msgsA.error ?? msgsB.error)!.message}</div>}
            {editor?.notice && editor.open === null && <NoticeView notice={editor.notice} onDismiss={editor.dismiss} />}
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
                  gistBehind={revs.data?.sync?.gist?.behind ?? 0}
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
        </EditContext.Provider>
      </MentionNames.Provider>
    </MergeAt.Provider>
  );
}

/** Render the viewer into `el`, reading through `source`; `home`: the list of sessions it's one of (`thrds ui`), for
 * the rail to link back to. */
export function mount(source: Api, el: HTMLElement = document.getElementById("root")!, home?: string): void {
  api = source;
  homeHref = home;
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
