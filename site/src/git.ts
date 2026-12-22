/**
 * A gist's history as the engine reads it (`Raw`), from an isomorphic-git clone: the same shape the Python server's
 * `/api/raw` sends for a local session (`thrds.versions.raw_json`). The page clones into IndexedDB (LightningFS) and
 * fetches only what's new on later visits; the Worker clones into memory.
 */
import git, { type HttpClient, type PromiseFsClient } from "isomorphic-git";
import { parse } from "yaml";
import type { Raw } from "../../src/version-view/data.js";
import type { RawRevision } from "../../src/versions/index.js";

/** A 20- or 32-byte hex gist id. */
export const GIST_ID = /^(?:[0-9a-f]{20}|[0-9a-f]{32})$/;

export interface Repo {
  fs: PromiseFsClient;
  dir: string;
}

/** git's `%s`: the first paragraph of a message, its lines joined by spaces. */
export function subject(message: string): string {
  return message.replace(/^\s+/, "").split(/\n\s*\n/)[0]!.replace(/\s*\n\s*/g, " ").trim();
}

const utf8 = new TextDecoder("utf-8");

/** A blob's text: Latin-1 (one character per byte) when it has a NUL byte, like `raw_json`, else UTF-8 with
 * replacement characters. */
export function blobText(b: Uint8Array): string {
  if (!b.includes(0)) return utf8.decode(b);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
}

/** The bytes `blobText` decoded as Latin-1. */
export function latin1Bytes(s: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  md: "text/markdown; charset=utf-8",
  yml: "text/yaml; charset=utf-8",
  json: "application/json",
};

/** `file`'s bytes at commit `sha` (Latin-1 text back to bytes, else UTF-8), and its type by extension: `null` when
 * that commit has no such file. */
export function fileAt(raw: Raw, sha: string, file: string): { oid: string; bytes: Uint8Array<ArrayBuffer>; type: string } | null {
  const oid = raw.trees[sha]?.[file];
  if (oid === undefined) return null;
  const text = raw.blobs[oid]!;
  const bytes = text.includes("\0") ? latin1Bytes(text) : new TextEncoder().encode(text);
  return { oid, bytes, type: MIME[file.split(".").pop()!.toLowerCase()] ?? "application/octet-stream" };
}

/** A gist id from what someone pastes: an id, or a gist URL (`gist.github.com/<owner>/<id>`, with or without `.git`). */
export function gistId(input: string): string | null {
  const m = input.trim().match(/(?:^|[/:])([0-9a-f]{20}|[0-9a-f]{32})(?:\.git)?\/?(?:[#?].*)?$/);
  return m ? m[1]! : null;
}

/** Clone `url` into `repo` (history only, no checkout), or fetch what's new into a clone already there, moving its
 * branch to the remote's head (a gist's history can be rewritten by a force-push). Returns the head commit. */
export async function sync({ fs, dir }: Repo, http: HttpClient, url: string, headers?: Record<string, string>): Promise<string> {
  const branch = await git.currentBranch({ fs, dir }).catch(() => undefined);
  if (branch === undefined) {
    await git.clone({ fs, http, dir, url, headers, noCheckout: true, singleBranch: true });
    return git.resolveRef({ fs, dir, ref: "HEAD" });
  }
  const { fetchHead } = await git.fetch({ fs, http, dir, url, headers, singleBranch: true });
  if (fetchHead === null) throw new Error(`fetched nothing from ${url}`);
  await git.writeRef({ fs, dir, ref: `refs/heads/${branch}`, value: fetchHead, force: true });
  return fetchHead;
}

/** A session's name: `session_slug` in its `thrds.yml`, if it has one. */
export function slugOf(raw: Raw, head: string): string | null {
  const oid = raw.trees[head]?.["thrds.yml"];
  if (oid === undefined) return null;
  try {
    const slug = (parse(raw.blobs[oid]!) as { session_slug?: unknown } | null)?.session_slug;
    return typeof slug === "string" && slug ? slug : null;
  } catch {
    return null; // A malformed thrds.yml names nothing; the history still shows.
  }
}

/** The clone's history from `head`, newest first, every commit's files and their blobs. The session is named by its
 * `thrds.yml` (else `fallback`); `me` is the head commit's author (locally it's the repo's git `user.name`, whom the
 * `slack` view shows on the session's own messages). */
export async function rawFromRepo({ fs, dir }: Repo, fallback: string, head?: string): Promise<Raw> {
  const ref = head ?? (await git.resolveRef({ fs, dir, ref: "HEAD" }));
  const log = await git.log({ fs, dir, ref });
  const revisions: RawRevision[] = log.map((c) => ({
    sha: c.oid,
    parent: c.commit.parent[0] ?? null,
    time: c.commit.committer.timestamp,
    author: c.commit.author.name,
    message: subject(c.commit.message),
    refs: c.oid === ref ? ["HEAD"] : [],
  }));
  const trees: Raw["trees"] = {};
  const blobs: Raw["blobs"] = {};
  for (const c of log) {
    const { tree } = await git.readTree({ fs, dir, oid: c.commit.tree });
    const files: Record<string, string> = {};
    for (const e of tree) {
      // Regular files only, as `GitReader.tree` keeps them: no symlinks, submodules or directories.
      if (e.type !== "blob" || !e.mode.startsWith("100")) continue;
      files[e.path] = e.oid;
      if (!(e.oid in blobs)) blobs[e.oid] = blobText((await git.readBlob({ fs, dir, oid: e.oid })).blob);
    }
    trees[c.oid] = files;
  }
  const raw: Raw = { session: fallback, me: log[0]?.commit.author.name ?? null, docHint: null, revisions, trees, blobs };
  raw.session = slugOf(raw, ref) ?? fallback;
  return raw;
}
