/**
 * The hosted viewer's backend (`specs/version-viewer.md` Phase 2): one deployment per org (`deployments/<org>.json`),
 * showing that org's session gists. It is not a CORS proxy, and answers no other site: it sends no CORS headers, so
 * only its own page can read it.
 *
 * - `GET /git/<id>.git/info/refs?service=git-upload-pack`, `POST /git/<id>.git/git-upload-pack`: a gist's git
 *   endpoints, read-only, for the page's own clone (gist.github.com sends no CORS headers). Bodies stream through.
 * - `GET /g/<id>/api/raw`: the history, cloned here instead (`ETag`: the head commit).
 * - `GET /g/<id>/api/{revisions,diff,lines,history,messages/<sha>}`: computed here, the JSON the local server used to
 *   compute; `GET /g/<id>/api/blob/<sha>/<file>`: a file at a commit.
 * - Anything else: the page (`ASSETS`, which answers `/g/<id>` with `index.html`).
 *
 * Every gist route checks the id (20 or 32 bytes of hex), a per-IP rate limit (`LIMIT`, Cloudflare's binding), and
 * the owner against `OWNERS`. The owner comes from where `gist.github.com/<id>` redirects (`/<owner>/<id>`), with no
 * token, cached for good since a gist's owner can't change.
 */
import { listServerRefs } from "isomorphic-git";
import http from "isomorphic-git/http/web";
import { diffJson, linesJson, memorySource, messagesJson, revisionsJson, Session } from "../../src/versions/index.js";
import type { Raw } from "../../src/version-view/data.js";
import { fileAt, GIST_ID, rawFromRepo, sync } from "./git.js";
import { memfs } from "./memfs.js";

export interface Env {
  ASSETS: Fetcher;
  /** Comma-separated GitHub logins whose gists this deployment shows, or `*` for any. */
  OWNERS: string;
  LIMIT?: RateLimit;
}

const UA = "git/thrds-viewer";
const IMMUTABLE = "public, max-age=31536000, immutable";
/** A response stays the same only when every revision it reads was named by its sha (a gist's refs move). */
const lasting = (...revs: (string | null)[]): string => (revs.every((v) => v === null || /^[0-9a-f]{7,40}$/.test(v)) ? IMMUTABLE : "no-store");
const PAIR_DEFAULT = 0.2;
const BLOB_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";

const json = (status: number, body: unknown, cache = "no-store", extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": cache, "X-Content-Type-Options": "nosniff", ...extra },
  });
const error = (status: number, message: string): Response => json(status, { error: message });

/** GitHub didn't answer as it should: a 502. */
class UpstreamError extends Error {}

/** A small JSON value cached under `key` (the Cache API is per data center; a miss just recomputes), unless `keep`
 * says not to. */
async function cached<T>(key: string, ttl: number, compute: () => Promise<T>, keep: (v: T) => boolean = () => true): Promise<T> {
  const req = new Request(`https://cache.thrds.internal/${key}`);
  const hit = await caches.default.match(req);
  if (hit) return (await hit.json()) as T;
  const value = await compute();
  if (keep(value)) await caches.default.put(req, new Response(JSON.stringify(value), { headers: { "Cache-Control": `max-age=${ttl}` } }));
  return value;
}

/** The gist's owner, from where it redirects: kept for good once found (it can't change). `null` when there's no such
 * gist, which isn't kept: the rate limit bounds how often that's asked. */
const owner = (id: string): Promise<string | null> =>
  cached(
    `owner/${id}`,
    31536000,
    async () => {
      const r = await fetch(`https://gist.github.com/${id}`, { method: "HEAD", redirect: "manual", headers: { "User-Agent": UA } });
      if (r.status === 404) return null;
      const m = r.headers.get("Location")?.match(/^https:\/\/gist\.github\.com\/([A-Za-z0-9-]+)\/[0-9a-f]+$/);
      if (r.status !== 301 && r.status !== 302) throw new UpstreamError(`couldn't look up gist ${id}'s owner: GitHub said ${r.status}`);
      if (!m) throw new UpstreamError(`couldn't look up gist ${id}'s owner: GitHub sent it elsewhere`);
      return m[1]!;
    },
    (login) => login !== null,
  );

/** Refuse a request for gist `id` that this deployment doesn't answer: a malformed id, a client over its rate, or a
 * gist owned by someone not in `OWNERS`. */
async function gate(req: Request, env: Env, id: string): Promise<Response | null> {
  if (!GIST_ID.test(id)) return error(404, "not a gist id");
  if (env.LIMIT) {
    const { success } = await env.LIMIT.limit({ key: req.headers.get("CF-Connecting-IP") ?? "" });
    if (!success) return error(429, "too many requests; try again in a minute");
  }
  const owners = env.OWNERS.split(",").map((o) => o.trim()).filter(Boolean);
  if (!owners.includes("*")) {
    const login = await owner(id);
    if (login === null) return error(404, `no gist ${id}`);
    if (!owners.includes(login)) return error(403, `this viewer shows gists by ${owners.join(", ")}, not ${login}`);
  }
  return null;
}

/** Pass a git smart-HTTP request through to the gist, read-only, without following redirects. */
async function git(req: Request, id: string, path: string, search: string): Promise<Response> {
  const fetching = path === "info/refs";
  if (fetching ? req.method !== "GET" || new URLSearchParams(search).get("service") !== "git-upload-pack" : req.method !== "POST") {
    return error(405, "only fetching is supported");
  }
  const headers = new Headers({ "User-Agent": UA });
  for (const h of ["Content-Type", "Accept", "Git-Protocol"]) {
    const v = req.headers.get(h);
    if (v) headers.set(h, v);
  }
  const r = await fetch(`https://gist.github.com/${id}.git/${path}${search}`, {
    method: req.method,
    headers,
    body: fetching ? undefined : req.body,
    redirect: "manual",
  });
  return new Response(r.body, {
    status: r.status,
    headers: { "Content-Type": r.headers.get("Content-Type") ?? "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

const gitUrl = (id: string) => `https://gist.github.com/${id}.git`;

/** The gist's head commit, asked of GitHub at most every 10 seconds (per data center), however many pages poll. */
const head = (id: string): Promise<string> =>
  cached(`head/${id}`, 10, async () => {
    const refs = await listServerRefs({ http, url: gitUrl(id), headers: { "User-Agent": UA }, prefix: "HEAD", symrefs: true });
    const h = refs.find((r) => r.ref === "HEAD")?.oid;
    if (h === undefined) throw new Error(`gist ${id} has no HEAD`);
    return h;
  });

/** The gist's history at its current head, cloned into memory once per head (and data center). */
async function raw(id: string): Promise<{ raw: Raw; head: string }> {
  const h = await head(id);
  const r = await cached(`raw/${id}/${h}`, 31536000, async () => {
    const repo = { fs: memfs(), dir: "/gist" };
    await sync(repo, http, gitUrl(id), { "User-Agent": UA });
    return rawFromRepo(repo, `gist ${id.slice(0, 7)}`, h);
  });
  return { raw: r, head: h };
}

/** Engine sessions for recent (gist, head, pair)s, kept while the isolate lives. */
const sessions = new Map<string, Session>();
function session(id: string, head: string, r: Raw, pair: number): Session {
  const key = `${id}/${head}/${pair}`;
  let s = sessions.get(key);
  if (s === undefined) {
    s = new Session(memorySource(r), { docHint: r.docHint, pair, scores: true });
    sessions.set(key, s);
    if (sessions.size > 16) sessions.delete(sessions.keys().next().value!);
  }
  return s;
}

/** Whether `If-None-Match` names `etag`. The comparison is weak: Cloudflare weakens the tag (`W/"…"`) when it compresses the body, and the page sends back what it got. */
const fresh = (header: string | null, etag: string): boolean =>
  header !== null && (header.trim() === "*" || header.split(",").some((t) => t.trim().replace(/^W\//, "") === etag));

async function api(req: Request, id: string, route: string, q: URLSearchParams): Promise<Response> {
  const { raw: r, head: h } = await raw(id);
  if (route === "raw") {
    const etag = `"${h}"`;
    if (fresh(req.headers.get("If-None-Match"), etag)) return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": "no-cache" } });
    return json(200, r, "no-cache", { ETag: etag });
  }
  const pair = q.has("pair") ? Number(q.get("pair")) : PAIR_DEFAULT;
  const s = session(id, h, r, pair);
  const sha = (name: string): string => {
    const v = q.get(name);
    if (v === null) throw new RangeError(`missing ${name}`);
    return s.resolve(v);
  };
  if (route === "revisions") return json(200, { session: r.session, ...revisionsJson(s) });
  if (route === "diff") {
    const a = q.get("a") ? sha("a") : null;
    return json(200, diffJson(s, a, sha("b"), q.get("ws") === "1"), lasting(q.get("a") || null, q.get("b")));
  }
  if (route === "lines") return json(200, linesJson(s, sha("a"), sha("b")), lasting(q.get("a"), q.get("b")));
  // A message's history runs on to HEAD, so it changes whenever HEAD does.
  if (route === "history") return json(200, { versions: s.history(sha("sha"), q.get("slug") ?? "", Number(q.get("i"))) });
  if (route.startsWith("messages/")) {
    const rev = route.slice("messages/".length);
    return json(200, messagesJson(s, s.resolve(rev), { me: r.me }), lasting(rev));
  }
  if (route.startsWith("blob/")) {
    const [, rev, ...rest] = route.split("/");
    const file = decodeURIComponent(rest.join("/"));
    const f = fileAt(r, s.resolve(rev!), file);
    if (f === null) return error(404, `no file ${file} at ${rev}`);
    // A gist's files are the owner's, not this site's: opened directly (an SVG, say), one runs sandboxed, with no
    // script and no access to this origin.
    return new Response(f.bytes, {
      headers: { "Content-Type": f.type, "Cache-Control": lasting(rev!), "X-Content-Type-Options": "nosniff", "Content-Security-Policy": BLOB_CSP },
    });
  }
  return error(404, `no endpoint /api/${route}`);
}

const GIT = /^\/git\/([^/]+)\.git\/(info\/refs|git-upload-pack)$/;
const API = /^\/g\/([^/]+)\/api\/(.+)$/;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const g = url.pathname.match(GIT);
    const a = g ? null : url.pathname.match(API);
    if (!g && !a) return env.ASSETS.fetch(req);
    const id = (g ?? a)![1]!;
    try {
      const refused = await gate(req, env, id);
      if (refused) return refused;
      if (g) return await git(req, id, g[2]!, url.search);
      if (req.method !== "GET") return error(405, "read-only");
      return await api(req, id, a![2]!, url.searchParams);
    } catch (e) {
      return error(e instanceof UpstreamError ? 502 : e instanceof RangeError ? 400 : 404, (e as Error).message);
    }
  },
} satisfies ExportedHandler<Env>;
