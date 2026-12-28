/**
 * A session's history from any source of commits and files (`thrds.versions.Session`): revisions, snapshots, diffs,
 * the timeline and one message's history, cached by sha. The source is synchronous: load a gist's history (or a
 * local repo's) first, then compute.
 */
import YAML from "yaml";
import { parseBlocks } from "./blocks.js";
import { changesOf, type Changes } from "./changes.js";
import { DEFAULTS, Differ, messageKey, type Diff, type Message, type SnapThread, type Snapshot, type Thresholds } from "./diff.js";
import { emptyFrontmatter, parseDoc, parseThread, serializeThread, type DocThread, type Frontmatter } from "./md.js";
import { isDict, str, truthy, WS } from "./py.js";
import { treeDiff, type FilePatch } from "./lines.js";
import { detectRenames } from "./renames.js";

/** Git's empty tree: the "before" side of a root commit. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** `thrds: <verb>` commit-message prefixes the CLI writes. */
export const TOOL_VERBS = [
  "init", "migrate", "push", "pull", "fetch", "promote", "adopt", "drop", "reopen", "archive", "capture", "reorder",
];

/** The working tree's pseudo-revision (`slck versions`, when session files differ from `HEAD`'s): first in the
 * revisions, its parent `HEAD`, its message `uncommitted changes` (`specs/viewer-pending-changes.md`). */
export const WORKTREE = "WORKTREE";

/** A revision as people read it: a short sha, or `uncommitted` for the working tree. */
export const revLabel = (sha: string): string => (sha === WORKTREE ? "uncommitted" : sha.slice(0, 7));

/** One commit, as a source gives it: `parent` its first parent (`null` for the root), `time` the committer time in
 * epoch seconds, `message` the subject line, `refs` the short names of the refs pointing at it. `WORKTREE` also has a
 * `stamp`, a hash of its files: its sha stays put while its files change, so caches keyed by sha key on this too. */
export interface RawRevision {
  sha: string;
  parent: string | null;
  time: number;
  author: string;
  message: string;
  refs: string[];
  stamp?: string;
}

export interface Revision extends RawRevision {
  kind: string;
}

/** Where a session's history comes from: a local repo through a server, or a gist cloned in the browser. */
export interface Source {
  /** The commits reachable from `HEAD`, newest first, in topological order (`git log --topo-order HEAD`). */
  revisions(): RawRevision[];
  /** The regular files at commit `sha`: name → blob id (session repos are flat). */
  tree(sha: string): Record<string, string>;
  /** A blob's contents as text (UTF-8). */
  blob(id: string): string;
  /** The tracking refs (`refs/remotes/<name>`: `staging`, `prod`, the gist mirror's branch), each's commit and its
   * time, in or out of `HEAD`'s history; `staging`'s and `prod`'s trees are in `tree`. */
  remotes?(): Record<string, RemoteRef>;
}

export interface RemoteRef {
  sha: string;
  time: number;
}

/** What a tracking remote last showed (`refs/remotes/<name>`) against the newest version. */
export interface RemoteSync {
  name: "staging" | "prod";
  sha: string;
  /** When thrds last saw it change (the snapshot commit's time). */
  time: number;
  /** The newest version's changes to the threads the remote holds (drafts for `staging`, posted ones for `prod`)
   * since then: what a push would send. `bookkeeping` when they match, `wsOnly` too when their files differ in
   * spacing alone. */
  changes: Changes;
}

export interface Sync {
  /** The gist mirror's branch; `behind`: how many commits on `HEAD`'s first-parent line are newer, `null` when it
   * isn't on that line. */
  gist: { ref: string; behind: number | null } | null;
  remotes: RemoteSync[];
}

/** Which threads each tracking remote holds, by their state: staging the unposted, prod the posted. */
const HOLDS: Record<RemoteSync["name"], (state: unknown) => boolean> = {
  staging: (st) => st === "draft" || st === "ready",
  prod: (st) => st === "posted",
};

/** `commit_kind(subject)`: `init`, `push`, … for a `thrds: <verb>` subject; `thrds` for another `thrds:` one; else
 * `edit`. */
export function commitKind(subject: string): string {
  const m = /^thrds: ([a-z-]+)/.exec(subject);
  if (m === null) return "edit";
  return TOOL_VERBS.includes(m[1]!) ? m[1]! : "thrds";
}

/** A sync commit's subject: `thrds: push staging`, `thrds: pull staging`, `thrds: pull staging → doc.md`. */
const SYNC_RE = /^thrds: (push|pull) ([\w-]+)/;

const THREAD_FILE_RE = /^(\d{2})-([a-zA-Z0-9_-]+)\.md$/;

/** `parse_thread_filename(name)`: `NN-slug.md` → `[index, slug]`, else `null`. */
export function parseThreadFilename(name: string): [number, string] | null {
  const m = THREAD_FILE_RE.exec(name);
  return m === null ? null : [Number(m[1]), m[2]!];
}

const EMOJI_IMG_RE = new RegExp(`!\\[:([a-z0-9_+\\-]+):\\]\\(([^)${WS}]+)\\)`, "gu");
const PREAMBLE_SLUG = "preamble";
const PREAMBLE_INDEX = 0;

type State = Record<string, unknown>;

const get = (o: unknown, k: string): unknown => (isDict(o) ? o[k] : undefined) ?? null;

function pyList(v: unknown): unknown[] {
  if (Array.isArray(v)) return [...v];
  if (typeof v === "string") return [...v];
  if (isDict(v)) return Object.keys(v);
  return [];
}

function pyIn(x: string, by: unknown): boolean {
  if (Array.isArray(by)) return by.includes(x);
  if (typeof by === "string") return by.includes(x);
  if (isDict(by)) return Object.hasOwn(by, x);
  return false;
}

function channelLabel(state: State, channel: unknown, threadTs: unknown): unknown {
  if (channel === null || channel === undefined) return null;
  const names = truthy(state.channel_names) ? state.channel_names : {};
  const name = typeof channel === "string" ? get(names, channel) : null;
  const label = truthy(name) ? `#${str(name)}` : channel;
  return truthy(threadTs) ? `${str(label)} (reply to ${str(threadTs)})` : label;
}

/** `_thread_meta(state, slug)`: `[state, target label, {remote: message ids}]`. */
function threadMeta(state: State, slug: string): [unknown, unknown, Record<string, unknown[]>] {
  const threads = truthy(state.threads) ? state.threads : {};
  const entry = get(threads, slug);
  if (isDict(entry)) {
    const remotes = truthy(entry.remotes) ? entry.remotes : {};
    const prod: Record<string, unknown> = { ...((truthy(get(remotes, "prod")) ? get(remotes, "prod") : {}) as object) };
    const staging: Record<string, unknown> = { ...((truthy(get(remotes, "staging")) ? get(remotes, "staging") : {}) as object) };
    if (truthy(entry.posted_msg_ts)) prod.msg_ts = entry.posted_msg_ts;
    if (isDict(entry.target)) {
      if (!Object.hasOwn(prod, "channel")) prod.channel = entry.target.channel ?? null;
      if (!Object.hasOwn(prod, "thread_ts")) prod.thread_ts = entry.target.thread_ts ?? null;
    }
    const channel = truthy(prod.channel) ? prod.channel : (state.prod_channel ?? null);
    const ids: Record<string, unknown[]> = {};
    for (const [name, p] of [["prod", prod], ["staging", staging]] as const) ids[name] = pyList(truthy(p.msg_ts) ? p.msg_ts : []);
    const st = Object.hasOwn(entry, "state") ? (entry.state ?? null) : "draft";
    return [st, channelLabel(state, channel, prod.thread_ts ?? null), ids];
  }
  const prodThreads = truthy(state.prod_threads) ? state.prod_threads : {};
  const posted = isDict(prodThreads) ? Object.entries(prodThreads).filter(([, by]) => pyIn(slug, by)).map(([c]) => c) : [];
  if (posted.length) return ["posted", channelLabel(state, posted[0], null), {}];
  if (state.doc_path !== undefined && state.doc_path !== null) return ["draft", channelLabel(state, state.prod_channel ?? null, null), {}];
  return [null, null, {}];
}

function messages(thread: DocThread, fm: Frontmatter, ids: Record<string, unknown[]>): Message[] {
  const ours = thread.messages.flatMap((m, i) => (m.author === null ? [i] : []));
  const msgIds = new Map<number, string[]>();
  for (const [remote, ts] of Object.entries(ids)) {
    if (ts.length && ts.length === ours.length) {
      ours.forEach((i, k) => {
        const list = msgIds.get(i) ?? [];
        list.push(`${remote}:${str(ts[k])}`);
        msgIds.set(i, list);
      });
    }
  }
  return thread.messages.map((m, i) => {
    let sender: string | null = null;
    let icon: string | null = null;
    if (m.author !== null) sender = `@${m.author}`;
    else {
      const ref = i === 0 ? fm.op_sender : m.sender;
      if (ref !== null) {
        const p = Object.hasOwn(fm.senders, ref) ? fm.senders[ref]! : null;
        sender = p !== null && p.name ? p.name : ref;
        if (p !== null) icon = p.icon_url || p.icon_emoji;
      }
    }
    return { md: m.content, blocks: parseBlocks(m.content), sender, icon, ids: msgIds.get(i) ?? [] };
  });
}

interface Parsed {
  thread: DocThread | null;
  frontmatter: Frontmatter;
  error: string | null;
  text: string;
}

function parse(text: string, slug: string): Parsed {
  try {
    const p = parseThread(text, slug);
    return { thread: p.thread, frontmatter: p.frontmatter, error: null, text: "" };
  } catch (e) {
    return { thread: null, frontmatter: emptyFrontmatter(), error: (e as Error).message, text };
  }
}

function snapThread(slug: string, index: number | null, file: string, parsed: Parsed, state: State): SnapThread {
  const [st, target, ids] = threadMeta(state, slug);
  if (parsed.thread === null) {
    return { slug, index, file, state: st, target, error: parsed.error, messages: [{ md: parsed.text, blocks: parseBlocks(parsed.text), sender: null, icon: null, ids: [] }] };
  }
  return { slug, index, file, state: st, target, error: null, messages: messages(parsed.thread, parsed.frontmatter, ids) };
}

function legacyThreads(text: string, file: string, state: State): SnapThread[] {
  const parsed = parseDoc(text);
  const fm = emptyFrontmatter(parsed.frontmatter.senders);
  const out: SnapThread[] = [];
  if (parsed.doc.preamble) {
    const t: DocThread = { messages: [{ content: parsed.doc.preamble, author: null, sender: null }], slug: PREAMBLE_SLUG };
    out.push(snapThread(PREAMBLE_SLUG, PREAMBLE_INDEX, file, parse(serializeThread(t, fm), PREAMBLE_SLUG), state));
  }
  parsed.doc.threads.forEach((t, k) => {
    const slug = t.slug || `thread-${k + 1}`;
    const textI = serializeThread({ messages: t.messages, slug }, fm);
    out.push(snapThread(slug, k + 1, file, parse(textI, slug), state));
  });
  return out;
}

function stem(name: string): string {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

const emojiIn = (text: string): [string, string][] => [...text.matchAll(EMOJI_IMG_RE)].map((m) => [m[1]!, m[2]!]);

export interface SessionOptions extends Partial<Thresholds> {
  /** The doc a session whose `thrds.yml` isn't tracked (capture) keeps its threads in. */
  docHint?: string | null;
}

export class Session {
  readonly differ: Differ;
  readonly docHint: string | null;
  private revs: Revision[] | null = null;
  private bySha: Map<string, Revision> | null = null;
  private readonly snaps = new Map<string, Snapshot>();
  private readonly diffs = new Map<string, Diff>();
  private readonly parsed = new Map<string, Parsed>();
  /** Trees no commit has (`sync`'s comparison bases), by a made-up key. */
  private readonly extra = new Map<string, Record<string, string>>();

  constructor(
    readonly source: Source,
    opts: SessionOptions = {},
  ) {
    const { docHint = null, ...t } = opts;
    this.differ = new Differ({ ...DEFAULTS, ...t });
    this.docHint = docHint;
  }

  private tree(sha: string): Record<string, string> {
    return this.extra.get(sha) ?? this.source.tree(sha);
  }

  /** The commits reachable from `HEAD`, newest first, each with its `kind`. */
  revisions(): Revision[] {
    if (this.revs === null) {
      this.revs = this.source.revisions().map((r) => ({ ...r, refs: [...r.refs], kind: commitKind(r.message) }));
      this.bySha = new Map(this.revs.map((r) => [r.sha, r]));
    }
    return this.revs;
  }

  private revision(sha: string): Revision {
    this.revisions();
    const r = this.bySha!.get(sha);
    if (r === undefined) throw new Error(`no commit ${sha}`);
    return r;
  }

  /** `resolve(rev)`: a full sha from a hex prefix or a `HEAD`, `HEAD~n`, `HEAD^` name (first parents only). */
  resolve(rev: string): string {
    const revs = this.revisions();
    if (rev === WORKTREE && this.bySha!.has(rev)) return rev;
    // A first push's base (`timeline`'s `since`): before anything.
    if (rev === EMPTY_TREE) return rev;
    if (/^[0-9a-f]{4,64}$/.test(rev)) {
      const hits = revs.filter((r) => r.sha.startsWith(rev));
      if (hits.length !== 1) throw new Error(hits.length ? `ambiguous revision: ${rev}` : `not a revision: ${rev}`);
      return hits[0]!.sha;
    }
    const m = /^HEAD((?:[~^]\d*)*)$/.exec(rev);
    if (m === null || !revs.length) throw new Error(`not a revision: ${rev}`);
    // `HEAD` is the newest commit, under the working tree if that's first.
    let sha = revs[0]!.sha === WORKTREE ? revs[0]!.parent! : revs[0]!.sha;
    for (const step of m[1]!.match(/[~^]\d*/g) ?? []) {
      const n = step.length > 1 ? Number(step.slice(1)) : 1;
      if (step[0] === "^" && n > 1) throw new Error(`not a revision: ${rev} (only first parents are known)`);
      for (let k = 0; k < (step[0] === "^" ? Math.min(n, 1) : n); k++) {
        const p = this.revision(sha).parent;
        if (p === null) throw new Error(`not a revision: ${rev}`);
        sha = p;
      }
    }
    return sha;
  }

  /** `sha`'s first parent, or the empty tree for a root commit. */
  parent(sha: string): string {
    return this.revision(sha).parent ?? EMPTY_TREE;
  }

  private loadState(names: Record<string, string>): State {
    for (const [name, load] of [
      ["thrds.yml", (s: string) => YAML.parse(s, { version: "1.1" }) as unknown],
      ["thrds.json", (s: string) => JSON.parse(s) as unknown],
    ] as const) {
      if (Object.hasOwn(names, name)) {
        const data = load(this.source.blob(names[name]!));
        return isDict(data) ? data : {};
      }
    }
    return {};
  }

  /** `thrds.yml` (or legacy `thrds.json`) at commit `sha`; empty when the tree has neither. */
  state(sha: string): State {
    return sha === EMPTY_TREE ? {} : this.loadState(this.tree(sha));
  }

  /** `thrds.yml`'s `user_names` at the newest revision: user id → the name Slack shows in a mention (`<@U…>`). A
   * display-only cache, like `channel_names`, that `push` and `pull` only add to, so the newest is the most complete
   * and serves every revision. */
  userNames(): Record<string, string> {
    const newest = this.revisions()[0];
    const names = newest === undefined ? null : get(this.state(newest.sha), "user_names");
    return isDict(names) ? Object.fromEntries(Object.entries(names).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
  }

  /** The gist mirror's git remote (`thrds.yml`'s `gist_remote`, default `g`, newest revision), or `null` without a
   * gist. */
  gistRemote(): string | null {
    const newest = this.revisions()[0];
    const state = newest === undefined ? {} : this.state(newest.sha);
    if (!truthy(get(state, "gist_id"))) return null;
    const remote = get(state, "gist_remote");
    return typeof remote === "string" && remote !== "" ? remote : "g";
  }

  /** The session at commit `sha`. */
  snapshot(sha: string): Snapshot {
    let snap = this.snaps.get(sha);
    if (snap === undefined) {
      snap = sha === EMPTY_TREE ? { sha, layout: "empty", threads: [], emoji: {} } : this.buildSnapshot(sha);
      this.snaps.set(sha, snap);
    }
    return snap;
  }

  private buildSnapshot(sha: string): Snapshot {
    const names = this.tree(sha);
    const state = this.loadState(names);
    const emoji: Record<string, string> = {};
    const files = Object.keys(names)
      .flatMap((n) => {
        const p = parseThreadFilename(n);
        return p === null ? [] : [[p, n] as const];
      })
      .sort(([[ia, sa], na], [[ib, sb], nb]) => ia - ib || (sa < sb ? -1 : sa > sb ? 1 : 0) || (na < nb ? -1 : na > nb ? 1 : 0));
    if (files.length) {
      const threads = files.map(([[index, slug], name]) => {
        const k = `${names[name]}\0${slug}`;
        let parsed = this.parsed.get(k);
        if (parsed === undefined) {
          const text = this.source.blob(names[name]!);
          parsed = parse(text, slug);
          parsed.text = text;
          this.parsed.set(k, parsed);
        }
        for (const [n, f] of emojiIn(parsed.text)) emoji[n] = f;
        return snapThread(slug, index, name, parsed, state);
      });
      return { sha, layout: "threads", threads, emoji };
    }
    let doc: unknown = truthy(state.doc_path) ? state.doc_path : this.docHint;
    if (typeof doc !== "string" || !Object.hasOwn(names, doc)) {
      const mds = Object.keys(names).filter((n) => n.endsWith(".md") && n.toLowerCase() !== "readme.md");
      doc = mds.length === 1 ? mds[0]! : null;
    }
    if (doc === null) return { sha, layout: "empty", threads: [], emoji: {} };
    const file = doc as string;
    const text = this.source.blob(names[file]!);
    for (const [n, f] of emojiIn(text)) emoji[n] = f;
    let threads: SnapThread[];
    try {
      threads = legacyThreads(text, file, state);
    } catch (e) {
      threads = [{ slug: stem(file), index: null, file, error: (e as Error).message, state: null, target: null, messages: [{ md: text, blocks: parseBlocks(text), sender: null, icon: null, ids: [] }] }];
    }
    return { sha, layout: "doc", threads, emoji };
  }

  /** Thread slugs renamed from `a` to `b` (old → new), paired as `git diff -M` pairs files (`renames.ts`). */
  renames(a: string, b: string): Record<string, string> {
    if (a === EMPTY_TREE) return {};
    const ta = this.tree(a);
    const tb = this.tree(b);
    const found: Record<string, string> = {};
    for (const { from, to } of detectRenames(ta, tb, (id) => this.source.blob(id))) {
      const po = parseThreadFilename(from);
      const pn = parseThreadFilename(to);
      if (po && pn && po[1] !== pn[1]) found[po[1]] = pn[1];
    }
    return found;
  }

  /** `/api/lines`' `files`: `git diff -M a b`, one patch per changed file (`lines.ts`); `a` `null` is `b`'s
   * first parent. */
  lines(a: string | null, b: string): FilePatch[] {
    const from = a ?? this.parent(b);
    return treeDiff(from === EMPTY_TREE ? {} : this.tree(from), this.tree(b), (id) => this.source.blob(id));
  }

  /** `a` → `b`; `a` `null` is `b`'s first parent (the empty tree for a root commit). */
  diff(a: string | null, b: string, ws = false): Diff {
    const from = a ?? this.parent(b);
    const k = `${from}\0${b}\0${ws}`;
    let d = this.diffs.get(k);
    if (d === undefined) {
      const sa = this.snapshot(from);
      const sb = this.snapshot(b);
      const slugsA = new Set(sa.threads.map((t) => t.slug));
      const slugsB = new Set(sb.threads.map((t) => t.slug));
      const changed = slugsA.size !== slugsB.size || [...slugsA].some((s) => !slugsB.has(s));
      d = this.differ.diff(sa, sb, changed ? this.renames(from, b) : {}, ws);
      this.diffs.set(k, d);
    }
    return d;
  }

  /**
   * `/api/revisions`' `revisions`: each with its `summary` against its first parent, and its `changes`: against its
   * first parent too, but for a `push`, against `since`, the last sync with the same target on its first-parent line
   * (a `push` or `pull` of it, or an `adopt`; the empty tree for a first push): what the push sent.
   */
  timeline(): (Revision & { summary: string; changes: Changes; since?: string })[] {
    const revs = this.revisions();
    const bySha = new Map(revs.map((r) => [r.sha, r]));
    const sinceOf = (r: Revision): string | undefined => {
      const target = r.kind === "push" ? SYNC_RE.exec(r.message)?.[2] : undefined;
      if (target === undefined) return undefined;
      for (let o = r.parent === null ? undefined : bySha.get(r.parent); o !== undefined; o = o.parent === null ? undefined : bySha.get(o.parent)) {
        if (o.kind === "adopt" || SYNC_RE.exec(o.message)?.[2] === target) return o.sha;
      }
      return EMPTY_TREE;
    };
    const users = this.userNames();
    return revs.map((r) => {
      const since = sinceOf(r);
      const d = this.diff(r.parent, r.sha);
      const changes = changesOf(since === undefined ? d : this.diff(since, r.sha), users);
      if (changes.bookkeeping && this.spacingOnly(since ?? r.parent ?? EMPTY_TREE, r.sha)) changes.wsOnly = true;
      return { ...r, summary: d.summary, changes, ...(since === undefined ? {} : { since }) };
    });
  }

  /**
   * `/api/revisions`' `sync`: how far the gist mirror's branch is behind, and, for `staging` and `prod`, how the
   * newest version (the working tree's, if it differs) differs from what the remote last showed. A snapshot holds
   * only thread files, and often isn't in `HEAD`'s history, so each is compared as the newest version's tree with
   * the snapshot's copy of each thread the remote holds swapped in (or that thread's file removed, when the remote
   * hasn't got it): its `thrds.yml` pairs the messages as a push would.
   */
  sync(): Sync {
    const revs = this.revisions();
    const remotes = this.source.remotes?.() ?? {};
    let gist: Sync["gist"] = null;
    const g = this.gistRemote();
    if (g !== null) {
      const mine = (ref: string) => ref.startsWith(`${g}/`);
      const line: Revision[] = [];
      for (let r = revs.find((x) => x.sha !== WORKTREE); r !== undefined; r = r.parent === null ? undefined : this.bySha!.get(r.parent)) line.push(r);
      const ref = revs.flatMap((r) => r.refs).find(mine) ?? Object.keys(remotes).find(mine);
      if (ref !== undefined) {
        const at = line.findIndex((r) => r.refs.includes(ref) || r.sha === remotes[ref]?.sha);
        gist = { ref, behind: at >= 0 ? at : null };
      }
    }
    const out: RemoteSync[] = [];
    const newest = revs[0];
    const snap = newest === undefined ? null : this.snapshot(newest.sha);
    if (newest !== undefined && snap!.layout === "threads") {
      const users = this.userNames();
      for (const name of ["staging", "prod"] as const) {
        const remote = remotes[name];
        const held = snap!.threads.filter((t) => HOLDS[name](t.state));
        if (remote === undefined || !held.length) continue;
        const theirs = this.tree(remote.sha);
        const bySlug = new Map(
          Object.keys(theirs).flatMap((n) => {
            const p = parseThreadFilename(n);
            return p === null ? [] : [[p[1], n] as const];
          }),
        );
        const base = { ...this.tree(newest.sha) };
        for (const t of held) {
          const n = bySlug.get(t.slug);
          if (n === undefined) delete base[t.file];
          else base[t.file] = theirs[n]!;
        }
        const key = `${name}@${remote.sha}:${newest.sha}`;
        this.extra.set(key, base);
        const changes = changesOf(this.diff(key, newest.sha), users);
        // A trailing space the parser drops is no change to the diff, but the CLI's `diff` sees it.
        if (changes.bookkeeping && this.spacingOnly(key, newest.sha)) changes.wsOnly = true;
        out.push({ name, sha: remote.sha, time: remote.time, changes });
      }
    }
    return { gist, remotes: out };
  }

  /** Whether `a`'s and `b`'s files differ, and only in whitespace: a doubled space, or a trailing one the parser
   * drops before the diff sees it. */
  spacingOnly(a: string, b: string): boolean {
    const ta = a === EMPTY_TREE ? {} : this.tree(a);
    const tb = this.tree(b);
    const text = (t: Record<string, string>, f: string) => (t[f] === undefined ? "" : this.source.blob(t[f]!).replace(/\s+/g, ""));
    const differ = [...new Set([...Object.keys(ta), ...Object.keys(tb)])].filter((f) => ta[f] !== tb[f]);
    return differ.length > 0 && differ.every((f) => text(ta, f) === text(tb, f));
  }

  /** `/api/snapshot/<sha>`: the snapshot in the diff's shape, every thread, message and block unchanged. */
  snapshotJson(sha: string): Record<string, unknown> {
    const snap = this.snapshot(sha);
    const d = this.differ.diff(snap, snap);
    return { sha, layout: snap.layout, threads: d.threads, emoji: d.emoji };
  }

  private chain(): Revision[] {
    const revs = this.revisions();
    const out: Revision[] = [];
    let r: Revision | undefined = revs[0];
    while (r !== undefined) {
      out.push(r);
      r = r.parent ? this.bySha!.get(r.parent) : undefined;
    }
    return out;
  }

  /** `/api/history`: message `index` of thread `slug` at `sha`, followed along `HEAD`'s first-parent chain: each
   * revision where it was added or changed, with its diff from the previous version. */
  history(sha: string, slug: string, index: number): Record<string, unknown>[] {
    const chain = this.chain();
    const pos = chain.findIndex((r) => r.sha === sha);
    if (pos < 0) throw new Error(`${revLabel(sha)} isn't on HEAD's first-parent chain`);
    if (this.snapshot(sha).threads.find((t) => t.slug === slug)?.messages[index] === undefined) {
      throw new RangeError(`no message ${slug} [${index}] at ${revLabel(sha)}`);
    }
    const found: [string, string, number][] = [];
    let s = slug;
    let i = index;
    for (const r of chain.slice(pos)) {
      found.unshift([r.sha, s, i]);
      const t = findThread(this.diff(r.parent, r.sha), s);
      if (t === null) break;
      const m = (t.messages as Record<string, any>[]).find((m) => m.b === i);
      if (m === undefined || m.op === "ins" || t.op === "ins") break;
      s = ((t.events as Record<string, any>[]).find((e) => e.type === "rename")?.from as string | undefined) ?? s;
      i = m.a;
    }
    s = slug;
    i = index;
    for (const r of chain.slice(0, pos).reverse()) {
      const t = findThread(this.diff(r.parent, r.sha), s, true);
      if (t === null) break;
      const m = (t.messages as Record<string, any>[]).find((m) => m.a === i);
      if (m === undefined || m.b === null) break;
      s = t.slug as string;
      i = m.b;
      found.push([r.sha, s, i]);
    }
    const out: Record<string, unknown>[] = [];
    let prev: Message | null = null;
    for (const [rsha, ts, ti] of found) {
      const t = this.snapshot(rsha).threads.find((t) => t.slug === ts)!;
      const msg = t.messages[ti]!;
      if (prev !== null && messageKeyEq(prev, msg)) continue;
      const r = this.revision(rsha);
      out.push({ sha: rsha, time: r.time, message: r.message, kind: r.kind, slug: ts, index: ti, diff: this.differ.messageDiff(prev, msg) });
      prev = msg;
    }
    return out;
  }
}


const messageKeyEq = (a: Message, b: Message): boolean => messageKey(a) === messageKey(b);

function findThread(d: Diff, slug: string, before = false): Record<string, any> | null {
  for (const t of d.threads as Record<string, any>[]) {
    if (before) {
      const old = (t.events as Record<string, any>[]).find((e) => e.type === "rename")?.from ?? null;
      if ((old || t.slug) === slug && t.op !== "ins") return t;
    } else if (t.slug === slug && t.op !== "del") return t;
  }
  return null;
}
