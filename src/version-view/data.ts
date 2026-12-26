/**
 * Where the page's data comes from. `Api` is the viewer's API (revisions, diffs, line diffs, a message's history, a
 * revision's messages), behind one of two implementations:
 *
 * - `engineApi`: the page computes everything itself with the TS engine (`src/versions/`), from a session's raw history
 *   (`Raw`: commits, trees, blobs). Locally that's the Python server's `/api/raw`; hosted, a gist cloned over git.
 * - `httpApi`: a server computes it and the page fetches JSON (`/api/diff`, …): the hosted Worker, running the same
 *   engine.
 *
 * `blobUrl` is where an image file at a commit loads from (custom emoji, local images). `plans`, locally only, is what
 * `push` and `promote` would do (`/api/plan`), each asked for on demand: they cost Slack calls. `edits`, locally only,
 * writes the newest version's thread files (`/api/thread/<file>`), as the page's editor changes them (`edit.tsx`).
 *
 * `pair` (removed/added blocks at this word ratio get word highlights) is an engine parameter, so it's part of every
 * call that depends on it; `merge` is display-only (`render.tsx`'s `MergeAt`) and never reaches here.
 */
import {
  diffJson,
  linesJson,
  memorySource,
  messagesJson,
  parseThreadFilename,
  planJson,
  revisionsJson,
  Session,
  WORKTREE,
  type RawHistory,
  type RawPlan,
  type RawRevision,
} from "../versions/index.js";
import {
  EMPTY_TREE,
  noMessages,
  type HistoryVersion,
  type LinesFile,
  type Messages,
  type Plan,
  type PlanCaps,
  type PlanTarget,
  type PushOutcome,
  type Revisions,
  type SnapshotDiff,
} from "./types.js";

export { PAIR_DEFAULT } from "../plan-view/thresholds.js";
import { PAIR_DEFAULT } from "../plan-view/thresholds.js";

export interface Api {
  revisions(pair: number): Promise<Revisions>;
  diff(a: string | undefined, b: string, ws: boolean, pair: number): Promise<SnapshotDiff>;
  lines(a: string, b: string): Promise<{ files: LinesFile[] }>;
  history(sha: string, slug: string, index: number, pair: number): Promise<{ versions: HistoryVersion[] }>;
  messages(sha: string): Promise<Messages>;
  blobUrl(sha: string, file: string): string;
  plans?: Plans;
  edits?: Edits;
}

/** A thread file as the page read it: its text, and its blob id (what a write names as its `base`). */
export interface EditFile {
  text: string;
  base: string;
  /** Its text in the newest commit, when the newest version is the working tree and this file was edited since; what
   * discarding the local edits writes back. `null` otherwise, and for a file that commit doesn't have. */
  committed: string | null;
}

/** The loaded history's newest version (`sha`, and `stamp` for the working tree): its thread files. */
export interface EditFiles {
  sha: string;
  stamp: string | undefined;
  files: Record<string, EditFile>;
}

/** `PUT /api/thread/<file>`'s answer: saved (the file's new blob id), stale (what's on disk now; `null`: gone), or
 * refused. */
export type WriteOutcome = { kind: "saved"; base: string } | { kind: "stale"; error: string; content: string | null } | { kind: "failed"; error: string };

/** Where edits go: a server's `/api/edit` (may the page write?) and `/api/thread/<file>`. */
export interface EditSource {
  allowed(): Promise<boolean>;
  write(file: string, base: string, content: string): Promise<WriteOutcome>;
}

/** Editing the newest version's thread files: absent where there's no working tree (the hosted viewer). */
export interface Edits extends EditSource {
  /** The loaded history's newest version and its thread files; `null` before one has loaded. */
  files(): EditFiles | null;
}

/** `raw`'s newest version and its thread files. */
export function editFiles(raw: Raw): EditFiles | null {
  const newest = raw.revisions[0];
  if (newest === undefined) return null;
  const tree = raw.trees[newest.sha] ?? {};
  const head = newest.sha === WORKTREE && newest.parent !== null ? (raw.trees[newest.parent] ?? {}) : {};
  const files: Record<string, EditFile> = {};
  for (const [name, id] of Object.entries(tree)) {
    if (parseThreadFilename(name) === null || raw.blobs[id] === undefined) continue;
    const was = head[name];
    files[name] = { text: raw.blobs[id]!, base: id, committed: was !== undefined && was !== id ? (raw.blobs[was] ?? null) : null };
  }
  return { sha: newest.sha, stamp: newest.stamp, files };
}

export const serverEdits = (base = ""): EditSource => ({
  allowed: async () => (await getJson<{ edit: boolean }>(`${base}/api/edit`)).edit,
  async write(file, at, content) {
    const r = await fetch(`${base}/api/thread/${encodeURIComponent(file)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, base: at }),
    });
    const body = (await r.json().catch(() => ({}))) as { base?: string; error?: string; content?: string | null };
    if (r.ok && body.base !== undefined) return { kind: "saved", base: body.base };
    if (r.status === 409) return { kind: "stale", error: body.error ?? "stale", content: body.content ?? null };
    return { kind: "failed", error: body.error ?? `${r.status} ${r.statusText}` };
  },
});

/** The pending plans, drawable: absent where there's no working tree or Slack token to plan with. */
export interface Plans {
  caps(): Promise<PlanCaps>;
  plan(target: PlanTarget, pair: number): Promise<Plan>;
  /** Push to `target`'s remote, if the plan the page showed (its `digest`) still holds. */
  push(target: PlanTarget, digest: string, pair: number): Promise<PushOutcome>;
}

/** `POST /api/push`'s answer, before a stale one's plan is made drawable. */
export type RawPushOutcome =
  | { kind: "sent"; lines: string[] }
  | { kind: "stale"; error: string; plan: RawPlan }
  | { kind: "failed"; error: string; lines: string[] };

/** Where plans come from: a server's `/api/plan`, and its `/api/push`. */
export interface PlanSource {
  caps(): Promise<PlanCaps>;
  plan(target: PlanTarget): Promise<RawPlan>;
  push(remote: string, digest: string): Promise<RawPushOutcome>;
}

export const serverPlans = (base = ""): PlanSource => ({
  caps: () => getJson(`${base}/api/plan`),
  plan: ({ remote, slug }) => getJson(`${base}/api/plan?remote=${encodeURIComponent(remote)}${slug === undefined ? "" : `&slug=${encodeURIComponent(slug)}`}`),
  async push(remote, digest) {
    const r = await fetch(`${base}/api/push`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ remote, digest }) });
    const body = (await r.json().catch(() => ({}))) as { lines?: string[]; error?: string; plan?: RawPlan };
    if (r.ok) return { kind: "sent", lines: body.lines ?? [] };
    if (r.status === 409 && body.plan !== undefined) return { kind: "stale", error: body.error ?? "stale", plan: body.plan };
    return { kind: "failed", error: body.error ?? `${r.status} ${r.statusText}`, lines: body.lines ?? [] };
  },
});

/** The API base of a page served at `pathname`: its directory. `""` at `/` (`slck versions`); `/s/<path>` for a session
 * `thrds ui` serves under it. */
export const pageBase = (pathname: string): string => pathname.replace(/\/[^/]*$/, "");

/** A server's `/api/blob/<sha>/<file>`. */
export const serverBlobs =
  (base = "") =>
  (sha: string, file: string): string =>
    `${base}/api/blob/${sha}/${encodeURIComponent(file)}`;

/** A session's raw history, as `/api/raw` serves it. */
export interface Raw extends RawHistory {
  session: string;
  me: string | null;
  docHint: string | null;
}

/** A fetch of the raw history: `null` when it hasn't changed since the last one (an `ETag` match). */
export type RawLoader = () => Promise<Raw | null>;

/** `/api/raw` from `base`, skipping the parse when its `ETag` is the last one's (the browser revalidates it, so an
 * unchanged history costs a 304). */
export function rawLoader(base = ""): RawLoader {
  let etag: string | null = null;
  return async () => {
    const r = await fetch(`${base}/api/raw`);
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    const tag = r.headers.get("ETag");
    if (tag !== null && tag === etag) return null;
    etag = tag;
    return (await r.json()) as Raw;
  };
}

/** The viewer's API computed in the page, from the history `load` returns. Each `pair` value gets its own engine
 * session (sessions cache snapshots and diffs); a new history replaces them all. Images load from `blobUrl` (default:
 * the server's `/api/blob`), which may read the history through `raw` (the last one loaded, if any). */
export function engineApi(
  load: RawLoader,
  blobUrl: (sha: string, file: string, raw: Raw | null) => string = serverBlobs(),
  plans?: PlanSource,
  edits?: EditSource,
): Api {
  let raw: Raw | null = null;
  let sessions = new Map<number, Session>();
  const refresh = async (): Promise<Raw> => {
    const next = await load();
    if (next !== null) {
      raw = next;
      sessions = new Map();
    }
    if (raw === null) throw new Error("no history loaded");
    return raw;
  };
  const current = async (): Promise<Raw> => raw ?? refresh();
  const session = (r: Raw, pair: number): Session => {
    let s = sessions.get(pair);
    if (s === undefined) {
      s = new Session(memorySource(r), { docHint: r.docHint, pair, scores: true });
      sessions.set(pair, s);
    }
    return s;
  };
  return {
    async revisions(pair) {
      const r = await refresh();
      return { session: r.session, ...revisionsJson(session(r, pair)) } as Revisions;
    },
    async diff(a, b, ws, pair) {
      const s = session(await current(), pair);
      return diffJson(s, a === undefined ? null : s.resolve(a), s.resolve(b), ws) as unknown as SnapshotDiff;
    },
    async lines(a, b) {
      const s = session(await current(), PAIR_DEFAULT);
      return linesJson(s, s.resolve(a), s.resolve(b)) as unknown as { files: LinesFile[] };
    },
    async history(sha, slug, index, pair) {
      const s = session(await current(), pair);
      return { versions: s.history(s.resolve(sha), slug, index) } as unknown as { versions: HistoryVersion[] };
    },
    async messages(sha) {
      if (sha === EMPTY_TREE) return noMessages(sha);
      const r = await current();
      const s = session(r, PAIR_DEFAULT);
      return messagesJson(s, s.resolve(sha), { me: r.me }) as unknown as Messages;
    },
    blobUrl: (sha, file) => blobUrl(sha, file, raw),
    plans: plans && {
      caps: () => plans.caps(),
      async plan(target, pair) {
        const p = await plans.plan(target);
        const r = await current();
        return planJson(session(r, pair), p, { me: r.me }) as unknown as Plan;
      },
      async push(target, digest, pair) {
        const out = await plans.push(target.remote, digest);
        if (out.kind !== "stale") return out;
        // The fresh plan may be at files the loaded history hasn't seen yet: load it first.
        const r = await refresh();
        return { ...out, plan: planJson(session(r, pair), out.plan, { me: r.me }) as unknown as Plan };
      },
    },
    edits: edits && {
      allowed: () => edits.allowed(),
      write: (file, at, content) => edits.write(file, at, content),
      files: () => (raw === null ? null : editFiles(raw)),
    },
  };
}

export async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const body = (await r.json()) as (T & { error?: undefined }) | { error?: string } | null;
  if (!r.ok) throw new Error(body?.error ?? `${r.status} ${r.statusText}`);
  return body as T;
}

/** The viewer's API computed by a server at `base`. */
export function httpApi(base = ""): Api {
  const q = (pair: number) => (pair === PAIR_DEFAULT ? "" : `&pair=${pair}`);
  return {
    revisions: (pair) => getJson(`${base}/api/revisions${pair === PAIR_DEFAULT ? "" : `?pair=${pair}`}`),
    diff: (a, b, ws, pair) => getJson(`${base}/api/diff?b=${b}${a ? `&a=${a}` : ""}${ws ? "&ws=1" : ""}${q(pair)}`),
    lines: (a, b) => getJson(`${base}/api/lines?a=${a}&b=${b}`),
    history: (sha, slug, index, pair) => getJson(`${base}/api/history?sha=${sha}&slug=${encodeURIComponent(slug)}&i=${index}${q(pair)}`),
    messages: (sha) => (sha === EMPTY_TREE ? Promise.resolve(noMessages(sha)) : getJson(`${base}/api/messages/${sha}`)),
    blobUrl: serverBlobs(base),
  };
}

export type { RawRevision };
